"""Runtime device selection for CUDA and Ascend NPU inference."""
from __future__ import annotations

import torch


def _npu_namespace():
    try:
        import torch_npu  # noqa: F401
    except ImportError:
        return None
    namespace = getattr(torch, "npu", None)
    if namespace is None:
        return None
    return namespace


def _npu_available() -> bool:
    namespace = _npu_namespace()
    return bool(namespace and namespace.is_available())


def resolve_device(preference: str = "auto") -> torch.device:
    if preference not in {"auto", "cuda", "npu"}:
        raise RuntimeError(f"不支持的说话人识别设备：{preference}")
    if preference in {"auto", "cuda"} and torch.cuda.is_available():
        return torch.device("cuda")
    if preference in {"auto", "npu"} and _npu_available():
        return torch.device("npu")
    if preference == "npu":
        raise RuntimeError("说话人识别需要可用的 Ascend NPU 和 torch_npu")
    if preference == "cuda":
        raise RuntimeError("说话人识别需要可用的 CUDA GPU")
    raise RuntimeError("说话人识别需要可用的 CUDA GPU 或 Ascend NPU")


def device_error(preference: str = "auto") -> str | None:
    try:
        resolve_device(preference)
    except Exception as exc:
        return str(exc)
    return None
