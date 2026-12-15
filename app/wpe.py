"""Bounded-memory WPE dereverberation for imported mono audio."""
from __future__ import annotations

import warnings
from math import ceil

import numpy as np
from nara_wpe.utils import istft, stft
from nara_wpe.wpe import wpe_v7

from .recordings import SAMPLE_RATE


FFT_SIZE = 512
HOP_SIZE = 128
TAPS = 10
ITERATIONS = 3
BLOCK_SAMPLES = 60 * SAMPLE_RATE
CONTEXT_SAMPLES = 2 * SAMPLE_RATE


def delay_frames(delay_ms: int) -> int:
    """Convert a user-configured propagation delay to STFT frames."""
    if type(delay_ms) is not int or delay_ms <= 0:
        raise ValueError("WPE 延时必须是正整数毫秒")
    return max(1, ceil(delay_ms * SAMPLE_RATE / (HOP_SIZE * 1000)))


def context_samples(delay: int) -> int:
    """Return enough surrounding audio for the configured prediction delay."""
    if type(delay) is not int or delay <= 0:
        raise ValueError("WPE delay 必须是正整数帧")
    return max(CONTEXT_SAMPLES, (delay + TAPS) * HOP_SIZE)


def dereverberate(samples: np.ndarray, delay: int) -> np.ndarray:
    """Apply single-channel WPE while preserving the input sample count."""
    samples = np.asarray(samples, dtype=np.float32)
    if type(delay) is not int or delay <= 0:
        raise ValueError("WPE delay 必须是正整数帧")
    if samples.ndim != 1:
        raise ValueError("WPE 输入必须是单声道音频")
    if len(samples) < FFT_SIZE * 2 or not np.any(samples):
        return samples.copy()

    spectrum = stft(
        samples[None, :],
        size=FFT_SIZE,
        shift=HOP_SIZE,
        fading=True,
        pad=True,
    )
    if spectrum.shape[1] <= delay + TAPS:
        return samples.copy()
    filtered = np.empty_like(spectrum)
    with warnings.catch_warnings():
        warnings.filterwarnings("ignore", category=FutureWarning)
        for frequency in range(spectrum.shape[-1]):
            filtered[:, :, frequency] = wpe_v7(
                spectrum[:, :, frequency],
                taps=TAPS,
                delay=delay,
                iterations=ITERATIONS,
            )

    output = istft(filtered, size=FFT_SIZE, shift=HOP_SIZE, fading=True)[0]
    output = np.asarray(output[:len(samples)], dtype=np.float32)
    if len(output) != len(samples) or not np.isfinite(output).all():
        raise ValueError("WPE 输出音频无效")
    input_rms = float(np.sqrt(np.mean(samples * samples)))
    output_rms = float(np.sqrt(np.mean(output * output)))
    if input_rms > 1e-4 and output_rms < input_rms * 0.2:
        # WPE can predict away stationary tones and valid speech components. Keep the
        # raw block when the estimated output loses most of the input energy.
        return samples.copy()
    return np.clip(output, -1.0, 1.0)
