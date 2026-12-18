from __future__ import annotations

import asyncio
import json
import logging
import math
import time

from .state import SpeakerState, label_segment
from .worker import ModelWorker, WorkerError
from .jobs import ProcessingJobs
from .finalize import global_timeline, label_document, SegmentCorrector
from ..meetings import MeetingError
from ..recordings import SAMPLE_RATE, read_audio_summary

logger = logging.getLogger(__name__)

FINAL_TIMEOUT_BASE_SECONDS = 5 * 60
FINAL_TIMEOUT_SECONDS_PER_AUDIO_SECOND = 2
OFFLINE_WINDOW_SAMPLES = 160000
# One-second context keeps boundary decisions stable without realtime one-second cadence.
OFFLINE_STEP_SAMPLES = 144000


class DiarizationService:
    def __init__(self, store, models, minutes, settings, events, worker_factory=None, stage_summaries=None, system_settings=None):
        self.store, self.models, self.minutes = store, models, minutes
        self.settings, self.events, self.system_settings = settings, events, system_settings
        self.stage_summaries = stage_summaries
        self.worker_factory = worker_factory
        self.max_workers = settings.diarization_max_workers
        self.worker_idle_timeout_seconds = getattr(settings, "diarization_worker_idle_timeout_seconds", 30)
        self.task_queue = asyncio.Queue()
        self.workers = []
        self.worker_tasks = {}
        self.idle_workers = set()
        self.pool_condition = asyncio.Condition()
        self.dispatcher = None
        self.live = {}
        self.finalizers = {}
        self.dirty = set()
        self.closed = False
        self.jobs = ProcessingJobs(store)
        self.finish_lock = asyncio.Lock()
        self.final_slots = asyncio.Semaphore(self.max_workers)
        self.timers = {}
        self.next_run = {}

    def _new_worker(self):
        return self.worker_factory() if self.worker_factory else ModelWorker(self.settings)

    def readiness(self):
        return (self.worker_factory() if self.worker_factory else ModelWorker(self.settings)).readiness()

    def _voiceprint_candidates(self, meeting):
        configured = {
            item.get("voiceprint_id") for item in meeting.get("key_speakers", [])
            if isinstance(item, dict) and item.get("voiceprint_id")
        }
        if configured:
            return [row for row in self.store.list_voiceprints() if row["id"] in configured]
        if meeting.get("department_id"):
            scoped = self.store.list_voiceprints(department_id=meeting["department_id"])
        elif meeting.get("user_id"):
            scoped = self.store.list_voiceprints(user_id=meeting["user_id"])
        else:
            scoped = []
        return scoped or self.store.list_voiceprints()

    async def request(self, payload):
        future = asyncio.get_running_loop().create_future()
        async with self.pool_condition:
            if self.closed:
                raise RuntimeError("说话人识别服务已关闭")
            self.task_queue.put_nowait((payload, future))
            self.pool_condition.notify_all()
        try:
            return await future
        except asyncio.CancelledError:
            if not future.done():
                future.cancel()
            raise

    @staticmethod
    async def _ensure_worker_started(worker):
        ensure_started = getattr(worker, "ensure_started", None)
        if ensure_started is not None:
            await ensure_started()

    async def _dispatch_loop(self):
        while True:
            async with self.pool_condition:
                if self.closed:
                    return
                while (
                    self.task_queue.empty()
                    or len(self.workers) >= self.max_workers
                    or self.task_queue.qsize() <= len(self.idle_workers)
                ):
                    await self.pool_condition.wait()
                    if self.closed:
                        return
                while (
                    not self.task_queue.empty()
                    and len(self.workers) < self.max_workers
                    and self.task_queue.qsize() > len(self.idle_workers)
                ):
                    worker = self._new_worker()
                    self.workers.append(worker)
                    # Reserve this worker so the dispatcher does not create a duplicate.
                    self.idle_workers.add(worker)
                    task = asyncio.create_task(self._worker_loop(worker))
                    self.worker_tasks[worker] = task

    async def _worker_loop(self, worker):
        current = None
        try:
            while True:
                async with self.pool_condition:
                    if self.closed:
                        return
                    if self.task_queue.empty():
                        self.idle_workers.add(worker)
                        try:
                            await asyncio.wait_for(
                                self.pool_condition.wait(), self.worker_idle_timeout_seconds
                            )
                        except TimeoutError:
                            return
                        finally:
                            self.idle_workers.discard(worker)
                        if self.closed or self.task_queue.empty():
                            continue
                    current = self.task_queue.get_nowait()
                    self.idle_workers.discard(worker)
                    self.pool_condition.notify_all()
                payload, future = current
                if future.cancelled():
                    self.task_queue.task_done()
                    current = None
                    continue
                try:
                    await self._ensure_worker_started(worker)
                    result = await worker.request(payload)
                    if not future.done():
                        future.set_result(result)
                except asyncio.CancelledError:
                    if not future.done():
                        future.cancel()
                    raise
                except BaseException as exc:
                    if not future.done():
                        future.set_exception(exc)
                    return
                finally:
                    self.task_queue.task_done()
                    current = None
        finally:
            if current is not None:
                _, future = current
                if not future.done():
                    future.cancel()
                self.task_queue.task_done()
            try:
                await worker.close()
            finally:
                async with self.pool_condition:
                    self.idle_workers.discard(worker)
                    if worker in self.workers:
                        self.workers.remove(worker)
                    self.worker_tasks.pop(worker, None)
                    self.pool_condition.notify_all()

    async def embed(self, directory, samples):
        return await self.request({"type": "embed", "directory": str(directory.resolve()), "samples": samples})

    def notify(self, meeting_id):
        if self.closed or meeting_id in self.finalizers:
            return
        self.dirty.add(meeting_id)
        if meeting_id in self.live or meeting_id in self.timers:
            return
        delay = max(0, self.next_run.get(meeting_id, 0) - time.monotonic())
        if delay:
            self.timers[meeting_id] = asyncio.get_running_loop().call_later(delay, self._launch, meeting_id)
        else:
            self._launch(meeting_id)

    def _launch(self, meeting_id):
        self.timers.pop(meeting_id, None)
        if not self.closed and meeting_id not in self.finalizers and meeting_id not in self.live:
            self.next_run[meeting_id] = time.monotonic() + 1
            self.live[meeting_id] = asyncio.create_task(self._live(meeting_id))

    async def _status(self, meeting_id, status, error=""):
        transcript = self.store.transcript(meeting_id)
        doc = await asyncio.to_thread(transcript.read)
        processing = {"status": status, "error": error}
        if doc["processing"] == processing:
            return
        event = await asyncio.to_thread(transcript.update, processing=processing)
        self.events.publish(meeting_id, event)

    @staticmethod
    def _window(directory, processed, final=False):
        path = directory / "audio/manifest.json"
        if not path.exists():
            return None
        manifest = json.loads(path.read_text())
        for capture in manifest["captures"]:
            if capture["end"] <= processed:
                continue
            cursor = max(processed, capture["start"])
            next_end = capture["start"] + 160000 if cursor == capture["start"] else cursor + 16000
            if next_end > capture["end"]:
                if not final and not capture.get("closed"):
                    return None
                next_end = capture["end"]
            return {"type": "window", "directory": str(directory.resolve()),
                    "start": max(capture["start"], next_end - 160000), "end": next_end,
                    "fresh_from": cursor}
        return None

    @staticmethod
    def _offline_batches(directory, batch_size, processed=0):
        if batch_size < 1:
            raise ValueError("batch_size must be positive")
        manifest = json.loads((directory / "audio/manifest.json").read_text())
        batch = []
        for capture in manifest["captures"]:
            cursor, previous_end = capture["start"], None
            while cursor < capture["end"]:
                end = min(cursor + OFFLINE_WINDOW_SAMPLES, capture["end"])
                if end > processed:
                    batch.append({"start": cursor, "end": end,
                                  "fresh_from": capture["start"] if previous_end is None
                                  else max(processed, previous_end)})
                previous_end = end
                if len(batch) >= batch_size:
                    yield batch
                    batch = []
                if end == capture["end"]:
                    break
                cursor += OFFLINE_STEP_SAMPLES
        if batch:
            yield batch

    async def _apply(self, meeting_id, state):
        transcript = self.store.transcript(meeting_id)
        for _ in range(3):
            doc = await asyncio.to_thread(transcript.read)
            low = max(0, state.value["processed"] / 16 - 60000)
            changes = []
            for segment in doc["segments"]:
                if segment["end_ms"] <= low:
                    continue
                # Retain older assignments when the new window only covers a segment's tail.
                earlier = [t for t in segment.get("speaker_turns", []) if t["end_ms"] <= low]
                updated = label_segment(segment, earlier + state.value["turns"], state.value["processed"] / 16)
                if updated != segment:
                    changes.append(updated)
            names = {key: value for key, value in state.names.items() if doc["speakers"].get(key) != value}
            if not changes and not names:
                return
            event = await asyncio.to_thread(transcript.update, segments=changes, speakers=names,
                                            expected_revision=doc["revision"])
            if event:
                self.events.publish(meeting_id, event)
                if self.stage_summaries:
                    self.stage_summaries.notify_diarization(meeting_id)
                return

    async def _live(self, meeting_id):
        try:
            if error := self.readiness():
                self.next_run[meeting_id] = time.monotonic() + 30
                await self._status(meeting_id, "unavailable", error)
                return
            directory = self.store.directory(meeting_id)
            meeting = await asyncio.to_thread(self.store.get, meeting_id)
            candidates = await asyncio.to_thread(self._voiceprint_candidates, meeting)
            state = await asyncio.to_thread(SpeakerState, directory, candidates)
            await self._status(meeting_id, "pending")
            while meeting_id in self.dirty:
                self.dirty.discard(meeting_id)
                while request := await asyncio.to_thread(self._window, directory, state.value["processed"]):
                    result = await self.request(request)
                    await asyncio.to_thread(state.accept, result)
                    await self._apply(meeting_id, state)
                await self._apply(meeting_id, state)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            self.next_run[meeting_id] = time.monotonic() + 30
            logger.exception("Live diarization failed for %s", meeting_id)
            await self._status(meeting_id, "failed", str(exc) if isinstance(exc, WorkerError) else "说话人识别暂不可用，会议文字已保留。")
        finally:
            self.live.pop(meeting_id, None)
            self.dirty.discard(meeting_id)

    async def start(self):
        self.dispatcher = asyncio.create_task(self._dispatch_loop())
        for job in await asyncio.to_thread(self.jobs.recover):
            meeting_id = job["meeting_id"]
            if job["status"] == "queued":
                self._schedule(meeting_id)
            else:
                await self._status(meeting_id, job["status"], job["error"])
                await self._publish_minutes(meeting_id)

    async def finish(self, meeting_id, retry=False):
        async with self.finish_lock:
            meeting = await asyncio.to_thread(self.store.get, meeting_id)
            if meeting is None:
                raise MeetingError("会议不存在", 404)
            if meeting["status"] != "ended":
                raise MeetingError("请先结束会议，再校正说话人")
            if await asyncio.to_thread(self.jobs.queue, meeting_id, retry):
                if retry:
                    await self.reset_for_retry(meeting_id)
                if timer := self.timers.pop(meeting_id, None):
                    timer.cancel()
                await self._status(meeting_id, "queued")
                self._schedule(meeting_id)

    @staticmethod
    def _clear_diarization_files(directory):
        for name in (
            "speaker-state.json",
            "speaker-features.jsonl",
            "speaker-timeline.jsonl",
            "speaker-timeline.tmp",
            "speaker-corrections.json",
        ):
            (directory / name).unlink(missing_ok=True)

    async def reset_for_retry(self, meeting_id):
        directory = self.store.directory(meeting_id)
        await asyncio.to_thread(self._clear_diarization_files, directory)
        event = await asyncio.to_thread(self.store.transcript(meeting_id).reset_speakers)
        if event and self.events:
            self.events.publish(meeting_id, event)

    def _schedule(self, meeting_id):
        if meeting_id not in self.finalizers:
            task = asyncio.create_task(self._finalize(meeting_id))
            self.finalizers[meeting_id] = task
            def finished(completed):
                self.finalizers.pop(meeting_id, None)
                self.next_run.pop(meeting_id, None)
                self.dirty.discard(meeting_id)
                if not completed.cancelled() and completed.exception():
                    logger.error("Could not save finalization state for %s", meeting_id, exc_info=completed.exception())
            task.add_done_callback(finished)

    async def _publish_minutes(self, meeting_id):
        self.events.publish(meeting_id, {"type": "minutes", "minutes": await self.minutes.get(meeting_id)})

    async def _finalize(self, meeting_id):
        completed = False
        audio = None
        try:
            audio = await asyncio.to_thread(read_audio_summary, self.store.directory(meeting_id))
            if task := self.live.get(meeting_id):
                await task
            await self._status(meeting_id, "queued")
            async with self.final_slots:
                await asyncio.to_thread(self.jobs.set, meeting_id, "running")
                await self._status(meeting_id, "running")
                async with asyncio.timeout(self._final_timeout_seconds(
                    audio.samples if audio is not None else 0
                )):
                    if error := self.readiness():
                        raise WorkerError(error)
                    if not await self._correct(meeting_id):
                        raise WorkerError("未生成有效的说话人时间线，请检查音频内容或模型配置。")
            await asyncio.to_thread(self.jobs.set, meeting_id, "ready")
            await self._status(meeting_id, "ready")
            completed = True
        except asyncio.CancelledError:
            # Keep the durable running marker: startup retries at most twice.
            raise
        except Exception as exc:
            logger.warning("Diarization finalization failed for %s: %s", meeting_id, type(exc).__name__)
            message = str(exc) if isinstance(exc, WorkerError) else "说话人校正未完成，已保留原转写，可重试。"
            status = "unavailable" if self.readiness() else "failed"
            await asyncio.to_thread(self.jobs.set, meeting_id, status, message)
            await self._status(meeting_id, status, message)
        if completed and self.stage_summaries:
            try:
                if audio is not None:
                    await self.stage_summaries.finish(meeting_id, audio.samples)
                self.stage_summaries.notify_diarization(meeting_id)
            except Exception:
                logger.exception("Could not release stage summaries after diarization for %s", meeting_id)
        if not self.closed:
            await self._publish_minutes(meeting_id)

    async def _correct(self, meeting_id, offline=False):
        directory = self.store.directory(meeting_id)
        meeting = await asyncio.to_thread(self.store.get, meeting_id)
        candidates = await asyncio.to_thread(self._voiceprint_candidates, meeting)
        state = await asyncio.to_thread(SpeakerState, directory, candidates)
        if offline:
            batches = await asyncio.to_thread(
                lambda: list(self._offline_batches(directory, self.settings.diarization_batch_size,
                                                    state.value["processed"]))
            )
            for windows in batches:
                result = await self.request({"type": "offline_batch", "directory": str(directory.resolve()),
                                             "windows": windows})
                for window in result["windows"]:
                    await asyncio.to_thread(state.accept, window)
        else:
            while payload := await asyncio.to_thread(self._window, directory, state.value["processed"], True):
                result = await self.request(payload)
                await asyncio.to_thread(state.accept, result)
                await asyncio.sleep(0)  # Let waiting live meetings enter the worker pool.
        transcript = self.store.transcript(meeting_id)
        document = await asyncio.to_thread(transcript.read)
        if not state.log.exists():
            return False
        result = await self.request({"type": "cluster", "path": str(state.log.resolve())})
        names = await asyncio.to_thread(global_timeline, directory, result["centroids"], state)
        segments = await asyncio.to_thread(lambda: list(label_document(directory, document, state.value["processed"] / 16)))
        corrector = SegmentCorrector(directory, self.models, self.settings, self.system_settings, meeting["language"])
        changed, removed, number = [], [], document["next_segment_id"]
        original = {s["segment_id"]: s for s in document["segments"]}
        try:
            for segment in segments:
                try:
                    split = await corrector.split(segment)
                except Exception:
                    logger.warning("Keeping unsplit ASR segment %s/%s", meeting_id, segment["segment_id"])
                    split = None
                if split:
                    removed.append(segment["segment_id"])
                    for part in split:
                        child = {**segment, "segment_id": number,
                            "parent_segment_id": segment["segment_id"], "original_text": segment["text"],
                            "text": part["text"], "start_ms": part["start_ms"], "end_ms": part["end_ms"],
                            "speaker_ids": [part["speaker_id"]], "speaker_status": "assigned",
                            "speaker_turns": []}
                        changed.append(label_segment(child, segment["speaker_turns"], part["end_ms"]))
                        number += 1
                elif segment != original[segment["segment_id"]]:
                    changed.append(segment)
            if changed or removed or names or document["speakers"] != names:
                event = await asyncio.to_thread(transcript.update, segments=changed, remove=removed,
                    speakers=names, expected_revision=document["revision"], replace_speakers=True)
                if event is None:
                    raise WorkerError("校正时转写版本发生变化，请重试。")
                self.events.publish(meeting_id, event)
        finally:
            await corrector.close()
        return True

    def _final_timeout_seconds(self, samples: int) -> float:
        if self.settings.diarization_final_timeout_seconds is not None:
            return self.settings.diarization_final_timeout_seconds
        duration = samples / SAMPLE_RATE if samples > 0 else self.settings.audio_import_max_seconds
        windows = max(1, math.ceil(duration))
        # shortcut: budget two wall-clock seconds per fresh audio second; replace
        # with measured throughput if the diarization model or stride changes.
        return FINAL_TIMEOUT_BASE_SECONDS + windows * FINAL_TIMEOUT_SECONDS_PER_AUDIO_SECOND

    async def correct_import(self, meeting_id):
        """The import job owns persistence for uploaded-audio speaker correction."""
        await self._status(meeting_id, "queued")
        try:
            async with self.final_slots:
                await self._status(meeting_id, "running")
                if error := self.readiness():
                    await self._status(meeting_id, "unavailable", error)
                    return False
                audio = await asyncio.to_thread(read_audio_summary, self.store.directory(meeting_id))
                async with asyncio.timeout(self._final_timeout_seconds(
                    audio.samples if audio is not None else 0
                )):
                    completed = await self._correct(meeting_id, offline=True)
                if not completed:
                    await self._status(meeting_id, "failed", "未生成有效的说话人时间线，请检查音频内容或模型配置。")
                    return False
            await self._status(meeting_id, "ready")
            return True
        except Exception as exc:
            logger.exception("Imported audio speaker correction failed for %s", meeting_id)
            await self._status(meeting_id, "failed", str(exc) if isinstance(exc, WorkerError)
                               else "说话人校正未完成，已保留转写，可重试。")
            return False

    async def close(self):
        self.closed = True
        async with self.pool_condition:
            self.pool_condition.notify_all()
        if self.dispatcher:
            self.dispatcher.cancel()
        for timer in self.timers.values():
            timer.cancel()
        self.timers.clear()
        tasks = [*self.live.values(), *self.finalizers.values()]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        worker_tasks = [*self.worker_tasks.values()]
        for task in worker_tasks:
            task.cancel()
        await asyncio.gather(*worker_tasks, return_exceptions=True)
        while not self.task_queue.empty():
            _, future = self.task_queue.get_nowait()
            if not future.done():
                future.cancel()
            self.task_queue.task_done()
        if self.dispatcher:
            await asyncio.gather(self.dispatcher, return_exceptions=True)
            self.dispatcher = None
        await asyncio.gather(*(w.close() for w in self.workers), return_exceptions=True)
