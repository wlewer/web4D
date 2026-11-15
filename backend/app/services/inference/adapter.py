"""推理适配层（InferenceBackend 抽象 + Mock / FreeOrbit4D 实现）。

设计要点（见 docs/技术方案-v1.0.md §2.6 / §6）：
- 编排与推理解耦：上层管线只依赖 InferenceBackend 接口。
- 所有适配器产出**完全相同契约**的 .4dv manifest（views/time_steps/fps/index[v][t]）。
- 每次生成写入独立 output_key 目录，避免重复运行覆盖旧资产。
- MockAdapter：CPU 合成占位帧，无需显存即可跑通整条数据流。
- FreeOrbit4DAdapter：一期首选真实生成器（单目视频 + 轨迹 → N 路 re-shot → .4dv）。
  真实推理在 CloudGPU(≥46GB) 容器内经 FreeOrbit4D 可执行文件完成；本机核显不跑真实模型。
"""
from __future__ import annotations

import asyncio
import json
import math
import subprocess
import time
import uuid
import zipfile
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Awaitable, Callable

import httpx

from app.core.config import settings


@dataclass
class InferenceResult:
    manifest_path: str
    frames_dir: str
    log: str


ProgressCallback = Callable[[float, str], Awaitable[None]]


async def _report(progress_cb: ProgressCallback | None, value: float, message: str) -> None:
    if progress_cb is not None:
        await progress_cb(max(0.0, min(1.0, value)), message)


class InferenceBackend:
    async def run(
        self,
        project_id: str,
        views: int,
        duration_sec: float,
        *,
        source_path: str | None = None,
        source_name: str | None = None,
        trajectory: str = "orbit",
        radius: float = 2.0,
        height: float = 1.2,
        output_key: str | None = None,
        progress_cb: ProgressCallback | None = None,
    ) -> InferenceResult:
        raise NotImplementedError


def _safe_output_base(project_id: str, output_key: str | None) -> Path:
    base = Path(settings.storage_root) / "outputs" / project_id
    if output_key:
        # output_key 由服务端生成，这里再做一次防御，禁止目录穿越
        if Path(output_key).name != output_key or output_key in {".", ".."}:
            raise ValueError("invalid output key")
        base = base / output_key
    return base


def _build_manifest(
    project_id: str,
    views: int,
    time_steps: int,
    fps: int,
    duration_sec: float,
    frames_dir: Path,
    *,
    trajectory: str,
    radius: float,
    height: float,
    run_id: str | None,
    source_path: str | None,
    source_name: str | None = None,
) -> Path:
    """构造 .4dv manifest（所有适配器的唯一契约真源）。"""
    manifest = {
        "format": "web4d-4dv",
        "version": "0.2",
        "project_id": project_id,
        "run_id": run_id,
        "trajectory": trajectory,
        "radius": radius,
        "height": height,
        "source_asset": source_name or (Path(source_path).name if source_path else None),
        "views": views,
        "time_steps": time_steps,
        "fps": fps,
        "duration_sec": duration_sec,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "index": [
            [f"frames/v{v:03d}_t{t:03d}.jpg" for t in range(time_steps)]
            for v in range(views)
        ],
    }
    manifest_path = frames_dir.parent / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest_path


class MockAdapter(InferenceBackend):
    """CPU 合成 view×time 占位帧 + .4dv manifest（编排优先占位）。"""

    async def run(
        self,
        project_id: str,
        views: int = 24,
        duration_sec: float = 10.0,
        *,
        source_path: str | None = None,
        source_name: str | None = None,
        trajectory: str = "orbit",
        radius: float = 2.0,
        height: float = 1.2,
        output_key: str | None = None,
        time_steps: int = 8,
        fps: int = 12,
        progress_cb: ProgressCallback | None = None,
    ) -> InferenceResult:
        from PIL import Image, ImageDraw

        await _report(progress_cb, 0.1, "mock: preparing frame matrix")
        base = _safe_output_base(project_id, output_key)
        frames_dir = base / "frames"
        frames_dir.mkdir(parents=True, exist_ok=True)
        orbit_px = max(18, min(86, radius * 14))
        vertical_px = max(0, min(48, height * 10))

        for v in range(views):
            theta = v / max(1, views) * 2 * math.pi
            for t in range(time_steps):
                img = Image.new("RGB", (256, 256), (10, 14, 23))
                d = ImageDraw.Draw(img)
                hue = int(v / max(1, views) * 255)
                cx = 128 + math.sin(theta) * (orbit_px if trajectory != "dolly" else orbit_px * 0.5)
                if trajectory == "spiral":
                    cx += math.sin(t / max(1, time_steps) * math.pi * 2) * 20
                cy = 128 - vertical_px + math.cos(theta) * 16
                cy += math.sin(t / max(1, time_steps) * math.pi * 2) * 36
                dot_radius = 32 if trajectory == "dolly" else 26
                d.ellipse(
                    [cx - dot_radius, cy - dot_radius, cx + dot_radius, cy + dot_radius],
                    fill=(hue, 120, 200),
                )
                d.text((12, 12), f"V{v} T{t} {trajectory}", fill=(230, 230, 230))
                img.save(frames_dir / f"v{v:03d}_t{t:03d}.jpg")

        manifest = _build_manifest(
            project_id,
            views,
            time_steps,
            fps,
            duration_sec,
            frames_dir,
            trajectory=trajectory,
            radius=radius,
            height=height,
            run_id=output_key,
            source_path=source_path,
            source_name=source_name,
        )
        await _report(progress_cb, 1.0, "mock: frames ready")
        return InferenceResult(
            str(manifest),
            str(frames_dir),
            f"mock generated {views * time_steps} frames ({trajectory}, r={radius}, h={height})",
        )


class FreeOrbit4DAdapter(InferenceBackend):
    """CloudGPU 档真实生成器；未配置二进制时仅生成本地 CPU 占位，不冒充模型推理。"""

    async def run(
        self,
        project_id: str,
        views: int = 24,
        duration_sec: float = 10.0,
        *,
        source_path: str | None = None,
        source_name: str | None = None,
        trajectory: str = "orbit",
        radius: float = 2.0,
        height: float = 1.2,
        output_key: str | None = None,
        time_steps: int = 8,
        fps: int = 12,
        progress_cb: ProgressCallback | None = None,
    ) -> InferenceResult:
        await _report(progress_cb, 0.1, "freeorbit4d: preparing re-shot")
        base = _safe_output_base(project_id, output_key)
        frames_dir = base / "frames"
        frames_dir.mkdir(parents=True, exist_ok=True)

        bin_path = settings.freeorbit4d_bin
        if bin_path and Path(bin_path).exists():
            self._run_real(
                bin_path, source_path, views, time_steps, frames_dir, trajectory, radius, height
            )
            log = (
                f"freeorbit4d real re-shot: {views} cameras "
                f"({trajectory}, r={radius}, h={height})"
            )
        else:
            self._cpu_reshoot(views, time_steps, frames_dir, trajectory, radius, height)
            log = (
                f"freeorbit4d CPU re-shot placeholder: {views} cameras "
                f"({trajectory}, r={radius}, h={height}); set WEB4D_FREEORBIT4D_BIN for real inference"
            )

        manifest = _build_manifest(
            project_id,
            views,
            time_steps,
            fps,
            duration_sec,
            frames_dir,
            trajectory=trajectory,
            radius=radius,
            height=height,
            run_id=output_key,
            source_path=source_path,
            source_name=source_name,
        )
        await _report(progress_cb, 1.0, "freeorbit4d: frames ready")
        return InferenceResult(str(manifest), str(frames_dir), log)

    def _cpu_reshoot(
        self,
        views: int,
        time_steps: int,
        frames_dir: Path,
        trajectory: str,
        radius: float,
        height: float,
    ) -> None:
        """CPU 占位 re-shot：从 N 个轨道机位观察随时间运动的主体。

        仅用于本地验证编排与契约；不执行真实 FreeOrbit4D 模型推理。
        """
        from PIL import Image, ImageDraw

        base_radius = max(28.0, min(105.0, radius * 32))
        vertical_offset = max(-36.0, min(36.0, (height - 1.2) * 18))
        for v in range(views):
            theta = v / max(1, views) * 2 * math.pi
            for t in range(time_steps):
                phase = t / max(1, time_steps)
                cam_radius = base_radius
                if trajectory == "spiral":
                    theta_t = theta + phase * math.pi / 2
                    cam_radius = base_radius * (0.78 + phase * 0.42)
                elif trajectory == "dolly":
                    theta_t = theta
                    cam_radius = base_radius * (0.5 + phase)
                else:
                    theta_t = theta

                cam_x = math.cos(theta_t) * cam_radius
                cam_y = math.sin(theta_t) * cam_radius + vertical_offset
                img = Image.new("RGB", (256, 256), (8, 10, 18))
                d = ImageDraw.Draw(img)
                d.ellipse(
                    [128 + cam_x - 22, 128 + cam_y - 22, 128 + cam_x + 22, 128 + cam_y + 22],
                    fill=(180, 90, 200),
                )
                mx = 128 + math.sin(phase * math.pi * 2) * 44
                my = 128 + math.cos(phase * math.pi * 2) * 44 - vertical_offset * 0.3
                d.ellipse([mx - 12, my - 12, mx + 12, my + 12], fill=(34, 211, 238))
                d.text((8, 8), f"FO4D V{v} T{t}", fill=(230, 230, 230))
                img.save(frames_dir / f"v{v:03d}_t{t:03d}.jpg")

    def _run_real(
        self,
        bin_path: str,
        source_path: str | None,
        views: int,
        time_steps: int,
        frames_dir: Path,
        trajectory: str,
        radius: float,
        height: float,
    ) -> None:
        """真实推理：逐机位调用 FreeOrbit4D，并把真实输出归一化为 manifest 帧名。"""
        input_video = source_path or settings.freeorbit4d_sample
        if not input_video:
            raise RuntimeError("FreeOrbit4D 需要源视频（source_asset_id）")
        if not Path(input_video).exists():
            raise RuntimeError(f"source video not found: {input_video}")

        for v in range(views):
            out = frames_dir / f"v{v:03d}"
            out.mkdir(parents=True, exist_ok=True)
            cmd = [
                bin_path,
                "--input",
                input_video,
                "--camera_index",
                str(v),
                "--num_cameras",
                str(views),
                "--time_steps",
                str(time_steps),
                "--trajectory",
                trajectory,
                "--radius",
                str(radius),
                "--height",
                str(height),
                "--output",
                str(out),
            ]
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=3600)
            if proc.returncode != 0:
                raise RuntimeError(f"FreeOrbit4D camera {v} failed: {proc.stderr}")
            self._collect_real_frames(out, frames_dir, v, time_steps)

    @staticmethod
    def _collect_real_frames(
        generated_dir: Path,
        frames_dir: Path,
        view_index: int,
        time_steps: int,
    ) -> None:
        """把模型输出目录中的图片归一到 frames/vNNN_tTTT.jpg。

        若 FreeOrbit4D 输出视频而非图片，这里会明确报错，避免产出不可播放的 manifest。
        """
        from PIL import Image, ImageOps

        exts = {".jpg", ".jpeg", ".png", ".webp"}
        files = sorted(
            p for p in generated_dir.rglob("*")
            if p.is_file() and p.suffix.lower() in exts
        )
        if not files:
            raise RuntimeError(
                f"FreeOrbit4D camera {view_index} produced no image frames in {generated_dir}; "
                "video output conversion is not implemented yet"
            )
        for t, src in enumerate(files[:time_steps]):
            with Image.open(src) as img:
                normalized = ImageOps.fit(img.convert("RGB"), (720, 720))
                normalized.save(frames_dir / f"v{view_index:03d}_t{t:03d}.jpg", quality=90)
        if len(files) < time_steps:
            raise RuntimeError(
                f"FreeOrbit4D camera {view_index} produced {len(files)} frames, "
                f"expected {time_steps}"
            )


def _safe_extract_zip(zip_path: Path, destination: Path) -> None:
    root = destination.resolve()
    with zipfile.ZipFile(zip_path) as zf:
        for info in zf.infolist():
            target = (destination / info.filename).resolve()
            if target != root and root not in target.parents:
                raise RuntimeError(f"unsafe artifact path: {info.filename}")
            zf.extract(info, destination)


class CPUPreviewAdapter(InferenceBackend):
    """无 GPU 的 2.5D 视差预览：解码源视频，做 CPU 透视/平移合成。

    这是“可交互预览”，不是生成式 4D 重建：不 hallucinate 新内容，不做真实
    6DoF，只用源帧 + 视角相关透视产生视差。质量与速度适合本地验证/分镜，
    不应冒充 4DAnyone。
    """

    async def run(
        self,
        project_id: str,
        views: int = 12,
        duration_sec: float = 10.0,
        *,
        source_path: str | None = None,
        source_name: str | None = None,
        trajectory: str = "orbit",
        radius: float = 2.0,
        height: float = 1.2,
        output_key: str | None = None,
        progress_cb: ProgressCallback | None = None,
        time_steps: int = 8,
    ) -> InferenceResult:
        if not source_path:
            raise RuntimeError("cpu-preview requires a source video")
        try:
            import cv2
            import numpy as np
        except ImportError as exc:
            raise RuntimeError(
                "cpu-preview requires opencv-python-headless and numpy"
            ) from exc

        await _report(progress_cb, 0.05, "cpu-preview: opening source video")
        base = _safe_output_base(project_id, output_key)
        frames_dir = base / "frames"
        frames_dir.mkdir(parents=True, exist_ok=True)

        cap = cv2.VideoCapture(str(source_path))
        if not cap.isOpened():
            raise RuntimeError(f"cannot decode source video: {source_path}")
        source_fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0) or 25.0
        frame_count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        source_duration = frame_count / source_fps if frame_count > 0 else duration_sec
        actual_duration = max(0.1, min(duration_sec, source_duration))
        time_steps = max(2, min(int(time_steps), 16))
        if frame_count > 0:
            indices = [
                min(frame_count - 1, round(i * (frame_count - 1) / max(1, time_steps - 1)))
                for i in range(time_steps)
            ]
        else:
            indices = list(range(time_steps))

        source_frames: list = []
        try:
            for index in indices:
                cap.set(cv2.CAP_PROP_POS_FRAMES, index)
                ok, frame = cap.read()
                if not ok or frame is None:
                    continue
                h, w = frame.shape[:2]
                side = min(h, w)
                x0 = (w - side) // 2
                y0 = (h - side) // 2
                square = frame[y0:y0 + side, x0:x0 + side]
                source_frames.append(
                    cv2.resize(square, (512, 512), interpolation=cv2.INTER_CUBIC)
                )
        finally:
            cap.release()
        if not source_frames:
            raise RuntimeError("source video contains no decodable frames")
        # 解码失败时以实际帧数为准，避免 manifest 索引指向不存在的帧
        time_steps = len(source_frames)

        depth_maps: list = []
        depth_model_used = False
        if settings.enable_cpu_depth:
            try:
                from app.services.inference.depth import DepthEstimator

                estimator = DepthEstimator(settings.depth_model_path)
                if estimator.available:
                    for index, frame in enumerate(source_frames):
                        depth_maps.append(estimator.estimate(frame, out_size=512))
                        await _report(
                            progress_cb,
                            0.12 + 0.12 * (index + 1) / len(source_frames),
                            f"cpu-preview: depth {index + 1}/{len(source_frames)}",
                        )
                    depth_model_used = bool(depth_maps)
            except Exception:
                depth_maps = []
                depth_model_used = False

        await _report(progress_cb, 0.26, "cpu-preview: estimating layered depth")
        median_frame = np.median(np.stack(source_frames), axis=0).astype(np.uint8)
        foreground_masks = []
        for frame in source_frames:
            diff = np.mean(
                np.abs(frame.astype(np.float32) - median_frame.astype(np.float32)),
                axis=2,
            )
            mask = (diff > 18).astype(np.uint8) * 255
            mask = cv2.morphologyEx(
                mask, cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8)
            )
            mask = cv2.morphologyEx(
                mask, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8)
            )
            mask = cv2.GaussianBlur(mask, (0, 0), 5)
            if float(mask.mean()) < 2.0:
                # 主体几乎不动时，使用中心椭圆作为保守前景先验
                mask = np.zeros((512, 512), dtype=np.uint8)
                cv2.ellipse(mask, (256, 300), (120, 190), 0, 0, 360, 255, -1)
                mask = cv2.GaussianBlur(mask, (0, 0), 18)
            foreground_masks.append(mask)

        nearness_maps: list = []
        if depth_model_used:
            for t, depth in enumerate(depth_maps):
                mask = foreground_masks[t]
                inside = depth[mask > 127]
                outside = depth[mask <= 127]
                if inside.size and outside.size and inside.mean() < outside.mean():
                    nearness = 1.0 - depth
                else:
                    nearness = depth
                nearness = cv2.GaussianBlur(nearness.astype(np.float32), (0, 0), 3)
                nearness_maps.append(nearness)

        grid_x, grid_y = np.meshgrid(
            np.arange(512, dtype=np.float32), np.arange(512, dtype=np.float32)
        )
        await _report(progress_cb, 0.30, "cpu-preview: synthesizing layered views")
        for v in range(views):
            angle = (v / max(1, views)) * 2 * math.pi
            base_shift = math.sin(angle) * 512 * 0.10 * (
                0.7 + min(radius, 8.0) / 16.0
            )
            shift_y = (height - 1.2) * 8.0
            zoom = 1.0 + 0.035 * math.cos(angle)
            for t, frame in enumerate(source_frames):
                phase = t / max(1, time_steps)
                if trajectory == "dolly":
                    zoom_t = zoom * (0.92 + phase * 0.16)
                    shift_t = base_shift * (0.6 + phase * 0.6)
                elif trajectory == "spiral":
                    zoom_t = zoom * (0.97 + phase * 0.06)
                    shift_t = base_shift + math.sin(phase * math.pi * 2) * 6
                else:
                    zoom_t = zoom
                    shift_t = base_shift

                bg_matrix = cv2.getRotationMatrix2D((256, 256), 0.0, zoom_t)
                bg_matrix[0, 2] += shift_t * 0.38
                bg_matrix[1, 2] += shift_y
                background = cv2.warpAffine(
                    frame,
                    bg_matrix,
                    (512, 512),
                    flags=cv2.INTER_LINEAR,
                    borderMode=cv2.BORDER_REFLECT_101,
                )

                mask_float = foreground_masks[t].astype(np.float32) / 255.0
                if nearness_maps and t < len(nearness_maps):
                    nearness = nearness_maps[t]
                    displacement = 0.28 + 0.72 * nearness
                    map_x = (
                        (grid_x - 256.0) / zoom_t + 256.0 - shift_t * displacement
                    ).astype(np.float32)
                    map_y = (
                        (grid_y - 256.0) / zoom_t + 256.0 - shift_y * displacement
                    ).astype(np.float32)
                    foreground = cv2.remap(
                        frame,
                        map_x,
                        map_y,
                        interpolation=cv2.INTER_LINEAR,
                        borderMode=cv2.BORDER_REFLECT_101,
                    )
                    alpha_map = np.clip(
                        0.25 * nearness + 0.75 * mask_float, 0.0, 1.0
                    )
                    mask_warped = cv2.remap(
                        alpha_map,
                        map_x,
                        map_y,
                        interpolation=cv2.INTER_LINEAR,
                        borderMode=cv2.BORDER_CONSTANT,
                        borderValue=0,
                    )
                else:
                    fg_matrix = cv2.getRotationMatrix2D((256, 256), 0.0, zoom_t * 1.015)
                    fg_matrix[0, 2] += shift_t
                    fg_matrix[1, 2] += shift_y
                    foreground = cv2.warpAffine(
                        frame,
                        fg_matrix,
                        (512, 512),
                        flags=cv2.INTER_LINEAR,
                        borderMode=cv2.BORDER_REFLECT_101,
                    )
                    mask_warped = cv2.warpAffine(
                        mask_float,
                        fg_matrix,
                        (512, 512),
                        flags=cv2.INTER_LINEAR,
                        borderMode=cv2.BORDER_CONSTANT,
                        borderValue=0,
                    )
                mask_warped = cv2.GaussianBlur(mask_warped, (0, 0), 2)
                mask_3 = np.repeat(mask_warped[:, :, None], 3, axis=2)
                result = foreground.astype(np.float32) * mask_3 + background.astype(
                    np.float32
                ) * (1.0 - mask_3)
                result = np.clip(result, 0, 255).astype(np.uint8)

                # 轻量锐化 + 局部对比增强，不改变几何内容
                blurred = cv2.GaussianBlur(result, (0, 0), 1.0)
                result = cv2.addWeighted(result, 1.18, blurred, -0.18, 0)
                lab = cv2.cvtColor(result, cv2.COLOR_BGR2LAB)
                l, a, b = cv2.split(lab)
                l = cv2.createCLAHE(clipLimit=1.25, tileGridSize=(8, 8)).apply(l)
                result = cv2.cvtColor(cv2.merge((l, a, b)), cv2.COLOR_LAB2BGR)
                cv2.imwrite(
                    str(frames_dir / f"v{v:03d}_t{t:03d}.jpg"),
                    result,
                    [int(cv2.IMWRITE_JPEG_QUALITY), 92],
                )
            await _report(
                progress_cb,
                0.30 + 0.65 * (v + 1) / max(1, views),
                f"cpu-preview: view {v + 1}/{views}",
            )

        manifest = {
            "format": "web4d-4dv",
            "version": "0.3",
            "render_mode": "frames",
            "project_id": project_id,
            "run_id": output_key,
            "engine": "cpu-preview",
            "engine_meta": {
                "method": "opencv-layered-2.5d-parallax",
                "layered": True,
                "depth_model": (
                    "depth-anything-v2-small-quantized" if depth_model_used else None
                ),
                "note": "CPU local layered preview; not 4DAnyone generative inference",
            },
            "source_asset": source_name or Path(source_path).name,
            "trajectory": trajectory,
            "radius": radius,
            "height": height,
            "views": views,
            "time_steps": time_steps,
            "fps": round(time_steps / actual_duration, 3),
            "source_fps": round(source_fps, 3),
            "duration_sec": round(actual_duration, 3),
            "created_at": datetime.now(timezone.utc).isoformat(),
            "index": [
                [f"frames/v{v:03d}_t{t:03d}.jpg" for t in range(time_steps)]
                for v in range(views)
            ],
        }
        manifest_path = base / "manifest.json"
        manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
        await _report(progress_cb, 1.0, "cpu-preview: frames ready")
        return InferenceResult(
            str(manifest_path),
            str(frames_dir),
            (
                f"cpu-preview generated {views * len(source_frames)} frames "
                f"(opencv layered 2.5d, depth={'yes' if depth_model_used else 'no'}, "
                f"source_fps={source_fps:.2f})"
            ),
        )


class RemoteGPUAdapter(InferenceBackend):
    """真实 GPU Worker 适配器：提交任务、轮询、下载 ZIP、校验 video-matrix manifest。"""

    def __init__(self, engine_key: str) -> None:
        self.engine_key = engine_key

    async def run(
        self,
        project_id: str,
        views: int = 6,
        duration_sec: float = 10.0,
        *,
        source_path: str | None = None,
        source_name: str | None = None,
        trajectory: str = "orbit",
        radius: float = 2.0,
        height: float = 1.2,
        output_key: str | None = None,
        progress_cb: ProgressCallback | None = None,
    ) -> InferenceResult:
        if not settings.gpu_worker_url:
            raise RuntimeError(
                "GPU worker is not configured; set WEB4D_GPU_WORKER_URL "
                "to run 4DAnyone instead of Mock"
            )
        if not source_path:
            raise RuntimeError(f"{self.engine_key} requires a source video")

        run_id = output_key or f"{int(time.time())}-{uuid.uuid4().hex[:8]}"
        base = _safe_output_base(project_id, run_id)
        base.mkdir(parents=True, exist_ok=True)
        job_config = {
            "project_id": project_id,
            "run_id": run_id,
            "source_name": source_name or Path(source_path).name,
            "engine": "4danyone",
            "views": views,
            "views_per_layer": views,
            "duration_sec": duration_sec,
            "fps": 24,
            "trajectory": trajectory,
            "radius": radius,
            "height": height,
        }
        headers = (
            {"Authorization": f"Bearer {settings.gpu_worker_token}"}
            if settings.gpu_worker_token
            else {}
        )
        timeout = httpx.Timeout(connect=20.0, read=120.0, write=300.0, pool=60.0)
        base_url = settings.gpu_worker_url.rstrip("/")
        job_id = ""

        async with httpx.AsyncClient(base_url=base_url, headers=headers, timeout=timeout) as client:
            await _report(progress_cb, 0.05, "gpu: uploading source video")
            try:
                with open(source_path, "rb") as source:
                    response = await client.post(
                        "/v1/jobs",
                        files={
                            "file": (
                                source_name or Path(source_path).name,
                                source,
                                "video/mp4",
                            )
                        },
                        data={"config": json.dumps(job_config, ensure_ascii=False)},
                    )
                response.raise_for_status()
                job_id = response.json()["id"]
                await _report(progress_cb, 0.1, f"gpu: queued ({job_id})")
            except Exception as exc:  # noqa: BLE001
                raise RuntimeError(f"GPU worker submit failed: {exc}") from exc

            deadline = time.monotonic() + settings.gpu_worker_timeout_sec
            last_progress = -1.0
            state: dict = {}
            while time.monotonic() < deadline:
                await asyncio.sleep(max(0.2, settings.gpu_worker_poll_sec))
                try:
                    state = (await client.get(f"/v1/jobs/{job_id}")).json()
                except Exception as exc:  # noqa: BLE001
                    raise RuntimeError(f"GPU worker poll failed: {exc}") from exc
                if state.get("status") == "failed":
                    raise RuntimeError(f"GPU worker job failed: {state.get('error')}")
                if state.get("status") == "cancelled":
                    raise RuntimeError("GPU worker job cancelled")
                if state.get("status") == "succeeded":
                    await _report(progress_cb, 0.9, "gpu: downloading artifact")
                    break
                remote_progress = float(state.get("progress") or 0.0)
                if remote_progress - last_progress >= 0.01:
                    last_progress = remote_progress
                    await _report(
                        progress_cb,
                        0.1 + remote_progress * 0.75,
                        f"gpu: {state.get('message') or state.get('status')}",
                    )
            else:
                raise RuntimeError(
                    f"GPU worker job {job_id} timed out after "
                    f"{settings.gpu_worker_timeout_sec}s"
                )

            zip_path = base / "artifact.zip"
            try:
                async with client.stream(
                    "GET", f"/v1/jobs/{job_id}/artifact"
                ) as artifact:
                    artifact.raise_for_status()
                    with zip_path.open("wb") as out:
                        async for chunk in artifact.aiter_bytes():
                            out.write(chunk)
            except Exception as exc:  # noqa: BLE001
                zip_path.unlink(missing_ok=True)
                raise RuntimeError(f"GPU artifact download failed: {exc}") from exc

        _safe_extract_zip(zip_path, base)
        zip_path.unlink(missing_ok=True)

        manifest_path = base / "manifest.json"
        if not manifest_path.is_file():
            raise RuntimeError("GPU artifact is missing manifest.json")
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        if manifest.get("render_mode") != "video-matrix":
            raise RuntimeError("GPU artifact is not a video-matrix asset")
        view_details = manifest.get("view_details") or []
        if len(view_details) != manifest.get("views"):
            raise RuntimeError("GPU artifact view_details count mismatch")
        for view in view_details:
            video_rel = str(view.get("video") or "")
            parts = Path(video_rel).parts
            if (
                not video_rel
                or Path(video_rel).is_absolute()
                or video_rel.startswith(("/", "\\"))
                or ".." in parts
                or not (base / video_rel).is_file()
            ):
                raise RuntimeError(f"GPU artifact has invalid or missing view video: {video_rel}")
        cameras_file = manifest.get("cameras_file")
        if cameras_file:
            camera_parts = Path(str(cameras_file)).parts
            if (
                Path(str(cameras_file)).is_absolute()
                or ".." in camera_parts
                or not (base / str(cameras_file)).is_file()
            ):
                raise RuntimeError("GPU artifact has invalid cameras_file")
        if (manifest.get("engine_meta") or {}).get("dry_run") and not settings.allow_dry_run_worker:
            raise RuntimeError(
                "GPU worker returned a dry-run artifact; "
                "set WEB4D_ALLOW_DRY_RUN_WORKER=true only for local control-plane tests"
            )

        await _report(progress_cb, 1.0, "gpu: artifact ready")
        return InferenceResult(
            str(manifest_path),
            str(base / "views"),
            f"gpu worker {self.engine_key}; job={job_id}; views={manifest.get('views')}",
        )


def get_backend(name: str) -> InferenceBackend:
    if name == "mock":
        return MockAdapter()
    if name == "cpu-preview":
        return CPUPreviewAdapter()
    if name == "freeorbit4d":
        return FreeOrbit4DAdapter()
    if name == "4danyone":
        return RemoteGPUAdapter("4danyone")
    raise ValueError(f"backend '{name}' not implemented (add a CloudGPUAdapter)")
