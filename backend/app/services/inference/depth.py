"""Depth Anything V2 Small ONNX CPU 深度估计（可选依赖）。

模型：depth-anything-v2-small-quantized.onnx
输入：pixel_values [1,3,518,518]，ImageNet normalize
输出：predicted_depth [1,518,518]
"""
from __future__ import annotations

import os
from pathlib import Path

import numpy as np


class DepthEstimator:
    def __init__(self, model_path: str) -> None:
        self.model_path = Path(model_path)
        self._session = None

    @property
    def available(self) -> bool:
        if not self.model_path.is_file():
            return False
        try:
            import onnxruntime  # noqa: F401
        except ImportError:
            return False
        return True

    def _get_session(self):
        if self._session is None:
            import onnxruntime as ort

            options = ort.SessionOptions()
            options.intra_op_num_threads = max(1, min(8, os.cpu_count() or 4))
            options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
            self._session = ort.InferenceSession(
                str(self.model_path),
                sess_options=options,
                providers=["CPUExecutionProvider"],
            )
        return self._session

    def estimate(self, frame_bgr: np.ndarray, out_size: int = 512) -> np.ndarray:
        """返回 0–1 的深度图；数值越大代表越远（由调用方按前景均值决定方向）。"""
        import cv2

        session = self._get_session()
        image = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2RGB)
        image = cv2.resize(image, (518, 518), interpolation=cv2.INTER_CUBIC)
        x = image.astype(np.float32) / 255.0
        mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
        std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
        x = (x - mean) / std
        x = np.transpose(x, (2, 0, 1))[None, ...]
        output = session.run(
            None, {session.get_inputs()[0].name: x}
        )[0][0]
        output = np.asarray(output, dtype=np.float32)
        lo, hi = np.percentile(output, (2.0, 98.0))
        if hi - lo < 1e-6:
            normalized = np.zeros_like(output)
        else:
            normalized = np.clip((output - lo) / (hi - lo), 0.0, 1.0)
        return cv2.resize(normalized, (out_size, out_size), interpolation=cv2.INTER_LINEAR)
