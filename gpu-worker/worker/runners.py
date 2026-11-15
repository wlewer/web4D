from __future__ import annotations

import asyncio
import json
import shutil
import subprocess
from pathlib import Path
from typing import Awaitable, Callable

from worker.config import settings
from worker.packaging import write_video_manifest
from worker.schemas import JobConfig, JobView

Progress = Callable[[float, str], Awaitable[None]]


async def _noop_progress(progress: float, message: str) -> None:
    return None


def _copy_view_videos(videos: list[Path], work_dir: Path) -> list[Path]:
    views_dir = work_dir / "views"
    views_dir.mkdir(parents=True, exist_ok=True)
    copied: list[Path] = []
    for index, src in enumerate(videos):
        dest = views_dir / f"{index:02d}{src.suffix.lower() or '.mp4'}"
        shutil.copy2(src, dest)
        copied.append(dest)
    return copied


def _view_records(
    videos: list[Path], camera_records: list[dict] | None = None
) -> list[JobView]:
    total = max(1, len(videos))
    by_id = {
        int(camera["camera_id"]): camera
        for camera in (camera_records or [])
        if isinstance(camera, dict) and "camera_id" in camera
    }
    records: list[JobView] = []
    for index, video in enumerate(videos):
        camera = by_id.get(index)
        pose = None
        if camera:
            pose = {
                key: camera.get(key)
                for key in ("layer_index", "pitch", "yaw", "K", "camera_to_world")
            }
        records.append(
            JobView(
                id=f"cam_{index:03d}",
                video=f"views/{video.name}",
                azimuth=(
                    float(camera["yaw"])
                    if camera and camera.get("yaw") is not None
                    else round(index / total * 360, 3)
                ),
                pose=pose,
            )
        )
    return records


def validate_4danyone_source(path: Path) -> None:
    """按官方要求做基础输入校验；没有 ffprobe 时交给官方 pipeline 报错。"""
    exe = shutil.which("ffprobe")
    if not exe:
        return
    proc = subprocess.run(
        [
            exe,
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-count_frames",
            "-show_entries",
            "stream=width,height,nb_read_frames,avg_frame_rate,duration",
            "-of",
            "json",
            str(path),
        ],
        capture_output=True,
        text=True,
        timeout=120,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"ffprobe failed: {proc.stderr[-1000:]}")
    stream = (json.loads(proc.stdout).get("streams") or [{}])[0]
    width = int(stream.get("width") or 0)
    height = int(stream.get("height") or 0)
    frames = int(stream.get("nb_read_frames") or 0)
    if frames and frames < 121:
        raise RuntimeError(f"4DAnyone requires at least 121 frames; got {frames}")
    if width < 1080 or height < 1080 or height <= width:
        raise RuntimeError(
            f"4DAnyone requires 1080p+ portrait video; got {width}x{height}"
        )


def _probe_video(path: Path) -> tuple[float | None, float | None]:
    """用 ffprobe 读取时长为播放器时间轴提供真实值；失败则由调用方回退。"""
    exe = shutil.which("ffprobe")
    if not exe:
        return None, None
    try:
        proc = subprocess.run(
            [
                exe,
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=avg_frame_rate,duration:format=duration",
                "-of",
                "json",
                str(path),
            ],
            capture_output=True,
            text=True,
            timeout=30,
        )
        if proc.returncode != 0:
            return None, None
        data = json.loads(proc.stdout)
        stream = (data.get("streams") or [{}])[0]
        duration_raw = stream.get("duration") or (data.get("format") or {}).get("duration")
        duration = float(duration_raw) if duration_raw else None
        rate = stream.get("avg_frame_rate", "0/1")
        num, _, den = rate.partition("/")
        fps = float(num) / float(den or 1) if float(den or 1) else None
        return duration, fps
    except Exception:
        return None, None


class SimulatorRunner:
    """本地控制面验证：复制 demo 视频为多视角视频，绝不冒充真实模型输出。"""

    async def run(
        self,
        job_dir: Path,
        source_path: Path,
        config: JobConfig,
        progress: Progress = _noop_progress,
    ) -> Path:
        job_dir = job_dir.resolve()
        source_path = source_path.resolve()
        await progress(0.15, "dry-run: collecting demo videos")
        work_dir = job_dir / "artifact"
        work_dir.mkdir(parents=True, exist_ok=True)

        demo_dir = Path(settings.demo_video_dir)
        demo_files = sorted(
            p for p in demo_dir.glob("*") if p.suffix.lower() in {".mp4", ".mov", ".webm"}
        )
        if not demo_files:
            demo_files = [source_path]
        await asyncio.sleep(0.2)

        videos: list[Path] = []
        for index in range(config.views):
            src = demo_files[index % len(demo_files)]
            videos.append(src)

        await progress(0.6, "dry-run: writing video matrix")
        copied = _copy_view_videos(videos, work_dir)
        views = _view_records(copied)
        cameras = {
            "source": "web4d dry-run",
            "views": [v.model_dump() for v in views],
        }
        (work_dir / "cameras.json").write_text(
            json.dumps(cameras, indent=2, ensure_ascii=False), encoding="utf-8"
        )
        write_video_manifest(
            work_dir,
            config,
            views,
            engine_meta={"runner": "simulator", "dry_run": True},
            cameras_file="cameras.json",
        )
        await progress(0.95, "dry-run: packaging artifact")
        return work_dir


class FourDAnyoneRunner:
    """真实 4DAnyone runner：调用官方 inference.py，收集多视角视频与 cameras.json。"""

    async def run(
        self,
        job_dir: Path,
        source_path: Path,
        config: JobConfig,
        progress: Progress = _noop_progress,
    ) -> Path:
        job_dir = job_dir.resolve()
        source_path = source_path.resolve()
        if not settings.four_d_anyone_root:
            raise RuntimeError(
                "WEB4D_WORKER_FOUR_D_ANYONE_ROOT is not set; "
                "point it at the cloned ant-research/4DAnyone repository"
            )
        root = Path(settings.four_d_anyone_root).resolve()
        inference = root / "inference.py"
        if not inference.is_file():
            raise RuntimeError(f"4DAnyone inference.py not found under {root}")

        await progress(0.1, "4DAnyone: preparing input")
        out_dir = job_dir / "4danyone"
        out_dir.mkdir(parents=True, exist_ok=True)
        cmd = [
            settings.python_bin,
            str(inference),
            "--video_path",
            str(source_path),
            "--output_dir",
            str(out_dir),
            "--views_per_layer",
            str(config.views_per_layer or config.views),
            "--seed",
            str(config.seed),
        ]
        if config.layer_pitches:
            cmd.extend(["--layer_pitches", config.layer_pitches])
        if config.start_yaw != 0.0:
            cmd.extend(["--start_yaw", str(config.start_yaw)])
        if config.yaw_span != 360.0:
            cmd.extend(["--yaw_span", str(config.yaw_span)])

        log_path = job_dir / "runner.log"
        await progress(0.2, "4DAnyone: running official inference.py")
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            cwd=str(root),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
        )
        try:
            stdout, _ = await asyncio.wait_for(
                proc.communicate(), timeout=settings.job_timeout_sec
            )
        except asyncio.TimeoutError as exc:
            proc.kill()
            await proc.wait()
            raise RuntimeError(f"4DAnyone timed out after {settings.job_timeout_sec}s") from exc
        except asyncio.CancelledError:
            proc.terminate()
            try:
                await asyncio.wait_for(proc.wait(), timeout=10)
            except asyncio.TimeoutError:
                proc.kill()
                await proc.wait()
            raise

        log_path.write_bytes(stdout or b"")
        if proc.returncode != 0:
            tail = (stdout or b"").decode("utf-8", errors="replace")[-4000:]
            raise RuntimeError(f"4DAnyone failed (exit {proc.returncode}): {tail}")

        await progress(0.75, "4DAnyone: collecting multiview videos")
        candidates = sorted(
            {
                p.parent
                for p in out_dir.rglob("videos/*.mp4")
                if p.is_file()
            }
        )
        if not candidates:
            raise RuntimeError(f"4DAnyone produced no videos under {out_dir}")
        videos_dir = max(candidates, key=lambda p: len(list(p.glob("*.mp4"))))
        video_files = sorted(videos_dir.glob("*.mp4"))
        if not video_files:
            raise RuntimeError("4DAnyone videos directory is empty")

        work_dir = job_dir / "artifact"
        work_dir.mkdir(parents=True, exist_ok=True)
        copied = _copy_view_videos(video_files, work_dir)

        cameras_src = next(out_dir.rglob("cameras.json"), None)
        cameras_name: str | None = None
        camera_records: list[dict] | None = None
        if cameras_src:
            shutil.copy2(cameras_src, work_dir / "cameras.json")
            cameras_name = "cameras.json"
            try:
                camera_payload = json.loads(cameras_src.read_text(encoding="utf-8"))
                camera_records = camera_payload.get("cameras")
            except (OSError, ValueError):
                camera_records = None
        views = _view_records(copied, camera_records)
        metadata_src = next(out_dir.rglob("metadata.json"), None)
        if metadata_src:
            shutil.copy2(metadata_src, work_dir / "metadata.json")

        duration, fps = _probe_video(copied[0])
        actual_config = config.model_copy(
            update={
                "duration_sec": duration or config.duration_sec,
                "fps": int(round(fps)) if fps else config.fps,
            }
        )
        write_video_manifest(
            work_dir,
            actual_config,
            views,
            engine_meta={
                "runner": "4danyone",
                "repository": "ant-research/4DAnyone",
                "repo_path": str(root),
                "source_fps": fps,
            },
            cameras_file=cameras_name,
        )
        await progress(0.95, "4DAnyone: packaging artifact")
        return work_dir


async def run_job(
    job_dir: Path,
    source_path: Path,
    config: JobConfig,
    progress: Progress = _noop_progress,
) -> Path:
    if settings.dry_run:
        return await SimulatorRunner().run(job_dir, source_path, config, progress)
    return await FourDAnyoneRunner().run(job_dir, source_path, config, progress)
