import { lazy, memo, Suspense, useEffect, useState } from "react"
import {
  ChevronDown,
  Download,
  FileText,
  LoaderCircle,
  RefreshCw,
  Sparkles,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { api, ApiError, authToken, errorMessage, formatDuration, importStatusLabel, type Meeting, type TranscriptSegment } from "@/lib/meetings"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"

const MinutesMarkdown = lazy(() => import("./minutes-markdown"))

function minutesErrorMessage(error: unknown) {
  if (error instanceof ApiError && error.status === 404 && error.message === "Not Found") {
    return "当前后端未提供会议纪要接口，请更新并重启后端服务后刷新状态。"
  }
  return errorMessage(error)
}

interface Minutes {
  meeting_id: string
  status: "not_started" | "generating" | "ready" | "failed"
  text: string
  file_path: string | null
  updated_at: string | null
  error: string
  available: boolean
  stale: boolean
}

export const MeetingMinutes = memo(function MeetingMinutes({
  meeting,
  modelsVersion,
  onConfigure,
}: {
  meeting: Meeting
  modelsVersion: number
  onConfigure?: () => void
}) {
  const [minutes, setMinutes] = useState<Minutes | null>(null)
  const [error, setError] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [revision, setRevision] = useState(0)
  const [generationOpen, setGenerationOpen] = useState(false)
  const [generationMode, setGenerationMode] = useState<"default" | "custom">("default")
  const [startSegmentId, setStartSegmentId] = useState("")
  const [endSegmentId, setEndSegmentId] = useState("")
  const generating = submitting || minutes?.status === "generating"
  const ended = meeting.status === "ended"
  const hasTranscript = !!meeting.text.trim()
  const importPending = !!meeting.import_job && meeting.import_job.status !== "ready"
  const correcting = ["queued", "running"].includes(meeting.processing?.status)
  const segments = meeting.segments || []

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const result = await api<Minutes>(`/api/meetings/${meeting.id}/minutes`, {
          signal: controller.signal,
        })
        if (controller.signal.aborted) return
        setMinutes(result)
        setError("")
      } catch (error) {
        if (!controller.signal.aborted) {
          setError(minutesErrorMessage(error))
        }
      }
    }
    void load()
    return () => {
      controller.abort()
    }
  }, [meeting.id, meeting.source, meeting.status, meeting.minutes_version, meeting.processing?.status, revision, modelsVersion])

  function openGenerator() {
    setGenerationMode("default")
    setStartSegmentId(segments[0] ? String(segments[0].segment_id) : "")
    setEndSegmentId(segments.at(-1) ? String(segments.at(-1)!.segment_id) : "")
    setError("")
    setGenerationOpen(true)
  }

  async function generate() {
    if (generating || correcting || importPending) return
    if (generationMode === "custom") {
      const startIndex = segments.findIndex((segment) => String(segment.segment_id) === startSegmentId)
      const endIndex = segments.findIndex((segment) => String(segment.segment_id) === endSegmentId)
      if (startIndex < 0 || endIndex < 0) {
        setError("请选择开始和结束转写片段")
        return
      }
      if (startIndex > endIndex) {
        setError("结束片段必须晚于开始片段")
        return
      }
    }
    setSubmitting(true)
    setError("")
    try {
      const payload = generationMode === "custom"
        ? {
            mode: generationMode,
            start_segment_id: Number(startSegmentId),
            end_segment_id: Number(endSegmentId),
          }
        : { mode: generationMode }
      const result = await api<Minutes>(`/api/meetings/${meeting.id}/minutes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })
      setMinutes(result)
      setRevision((value) => value + 1)
      setGenerationOpen(false)
    } catch (error) {
      setError(minutesErrorMessage(error))
    } finally {
      setSubmitting(false)
    }
  }

  const hint = importPending ? (meeting.import_job?.status === "failed" ? "导入处理失败，请点击音频卡片中的重试处理。" : `${importStatusLabel(meeting.import_job)}，完成后可手动生成纪要。`) : correcting
    ? "正在校正说话人，完成后可手动生成纪要。"
    : generating
    ? "正在整理核心结论、决策与待办，离开页面后仍会继续生成。"
    : !ended
      ? "结束会议并进入会议纪要页后，点击按钮生成纪要。"
      : !hasTranscript
        ? "本次会议没有转写内容，无法生成纪要。"
        : minutes && !minutes.available
          ? "请先在模型配置中添加大语言模型，即可生成会议纪要。"
          : minutes?.status === "failed"
            ? "生成未完成，可以重试。已有转写内容已保存。"
            : "点击生成后可选择完整转写或自定义时间段。"
  const failure = error || minutes?.error

  return (
    <>
    <Card className="minutes-card gap-0 rounded-xl py-0 shadow-none" aria-busy={generating}>
      <ScrollArea className="minutes-scroll">
        {minutes?.stale && <p className="minutes-message" role="status">转写已更新，可重新生成纪要。</p>}
        {failure && (
          <div className="minutes-message" role="alert">
            <p>{failure}</p>
            {error && (
              <Button size="sm" variant="ghost" onClick={() => setRevision((value) => value + 1)}>
                刷新状态
              </Button>
            )}
          </div>
        )}
        {generating && minutes?.text && (
          <p className="minutes-message" role="status">
            正在重新生成，以下保留上次保存的纪要。
          </p>
        )}
        {minutes?.text ? (
          <article
            id="minutes-text"
            className="minutes-text"
            aria-label="会议纪要正文"
            tabIndex={0}
          >
            <Suspense fallback={<p className="text-muted-foreground">正在显示纪要…</p>}>
              <MinutesMarkdown text={minutes.text} />
            </Suspense>
          </article>
        ) : (
          <div className="minutes-empty">
            <div className="document-empty">
              <div className="document-empty-icon">
                {generating || (!minutes && !error) ? (
                  <LoaderCircle className="size-6 animate-spin" />
                ) : (
                  <FileText className="size-6" />
                )}
              </div>
              <h3>
                {generating
                  ? "正在生成会议纪要"
                  : !minutes && !error
                    ? "正在读取会议纪要"
                    : "让会议有清晰的下一步"}
              </h3>
              <p>{hint}</p>
              {minutes && !minutes.available && onConfigure && (
                <Button variant="outline" size="sm" className="mt-4" onClick={onConfigure}>
                  配置模型
                </Button>
              )}
            </div>
          </div>
        )}
      </ScrollArea>
      <div className="transcript-footer minutes-footer">
        <div className="document-footer-actions">
          {ended && hasTranscript && minutes?.available && (
            <Button
              id="generate-minutes"
              variant="ghost"
              size="sm"
              disabled={generating || correcting || importPending}
              onClick={openGenerator}
              className="gap-1.5 text-xs"
            >
              {generating ? (
                <LoaderCircle className="animate-spin" />
              ) : minutes.text ? (
                <RefreshCw />
              ) : (
                <Sparkles />
              )}
              {importPending ? "等待导入完成" : correcting ? "等待校正" : generating
                ? "生成中"
                : minutes.status === "failed"
                  ? "重试生成"
                  : minutes.text
                    ? "重新生成"
                    : "生成纪要"}
            </Button>
          )}
          {minutes?.text && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm" className="gap-1.5 text-xs">
                  <Download />
                  导出纪要
                  <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem asChild>
                  <a id="download-minutes-markdown" href={`/api/meetings/${meeting.id}/minutes/download?format=markdown&token=${encodeURIComponent(authToken())}`}>
                    Markdown（.md）
                  </a>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <a id="download-minutes-docx" href={`/api/meetings/${meeting.id}/minutes/download?format=docx&token=${encodeURIComponent(authToken())}`}>
                    Word 文档（.docx）
                  </a>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>
    </Card>
    <Dialog open={generationOpen} onOpenChange={(open) => { if (!generating) setGenerationOpen(open) }}>
      <DialogContent className="w-[min(560px,calc(100vw-2rem))]">
        <DialogHeader>
          <DialogTitle>生成会议纪要</DialogTitle>
          <DialogDescription>选择纪要覆盖范围。自定义范围从转写片段的时间中选择。</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <label className="filter-field">
            <span className="text-sm font-medium">生成范围</span>
            <Select value={generationMode} onValueChange={(value) => setGenerationMode(value as "default" | "custom")}>
              <SelectTrigger aria-label="生成范围"><SelectValue /></SelectTrigger>
              <SelectContent
                position="popper"
                side="bottom"
                align="start"
                sideOffset={4}
                avoidCollisions={false}
                className="meeting-filter-menu"
              >
                <SelectItem value="default">默认范围（完整会议转写）</SelectItem>
                <SelectItem value="custom">自定义时间段</SelectItem>
              </SelectContent>
            </Select>
          </label>
          {generationMode === "custom" && (
            segments.length ? (
              <div className="grid gap-3">
                <p className="text-xs text-muted-foreground">请选择转写内容中的开始和结束时间，系统会包含两段之间的全部转写。</p>
                <SegmentSelect label="开始时间" value={startSegmentId} segments={segments} onChange={setStartSegmentId} />
                <SegmentSelect label="结束时间" value={endSegmentId} segments={segments} onChange={setEndSegmentId} />
              </div>
            ) : <p className="text-sm text-muted-foreground">当前转写没有可选的时间片段，无法使用自定义时间段。</p>
          )}
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setGenerationOpen(false)} disabled={generating}>取消</Button>
          <Button type="button" onClick={() => void generate()} disabled={generating || (generationMode === "custom" && (!segments.length || !startSegmentId || !endSegmentId))}>
            {generating && <LoaderCircle className="animate-spin" />}
            生成纪要
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    </>
  )
})

function SegmentSelect({
  label,
  value,
  segments,
  onChange,
}: {
  label: string
  value: string
  segments: TranscriptSegment[]
  onChange: (value: string) => void
}) {
  return (
    <label className="filter-field">
      <span className="text-sm font-medium">{label}</span>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger className="minutes-segment-trigger" aria-label={label}>
          <SelectValue placeholder={`选择${label}`} />
        </SelectTrigger>
        <SelectContent
          position="popper"
          side="bottom"
          align="start"
          sideOffset={4}
          avoidCollisions={false}
          className="meeting-filter-menu minutes-segment-menu"
        >
          {segments.map((segment) => (
            <SelectItem key={segment.segment_id} value={String(segment.segment_id)}>
              {formatDuration(segment.start_ms / 1000)} · {segment.text.slice(0, 80)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </label>
  )
}
