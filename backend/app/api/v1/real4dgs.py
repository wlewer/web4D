"""真实 4DGS 资产库 API：列清单 / 补下高清档 / 转码为引擎 ONNX / 任务状态。

设计约束（与项目红线一致）：
- 只操作本机镜像目录（models/sources/4dv / engine/public/models），不碰 web3D。
- case 必须来自官方清单 viewer-4dv.json 的白名单，杜绝任意路径/命令注入。
- 下载走官方公开 CDN（4DV 公开 demo），转码走项目内脚本；子进程以 argv 数组启动，不经 shell。
- 任务状态仅存内存（重启即失）：这是开发期工具，不是生产队列。
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
import threading
import time
import uuid
from collections import deque
from pathlib import Path
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, HTTPException

from app.core.asset_paths import ASSET_PATHS
from pydantic import BaseModel

router = APIRouter(tags=["real4dgs"])

_PROJECT = Path(__file__).resolve().parents[4]
_DV = ASSET_PATHS["dv"]
_DEMO = _DV / "4dgs" / "demo"
_MANIFEST = _DV / "api" / "v1" / "viewer-4dv.json"
_MODELS = ASSET_PATHS["models"]
_MASTERS = _MODELS / "4DGS" / "masters"
_SEQS = _MODELS / "4DGS" / "sequences"
_OUT = _PROJECT / "verify" / "out"
_VERIFY = _PROJECT / "verify"
_PY = _PROJECT / ".venv" / "Scripts" / "python.exe"
_PY = _PY if _PY.exists() else Path(sys.executable)

_JOBS: dict[str, dict[str, Any]] = {}
_LOCK = threading.Lock()
# 同一案例的 fetch/build 互斥：并发两次会同时写同一个 ONNX/motion，留下半新半旧文件。
_BUSY_CASES: set[str] = set()


def _claim_case(case: str, kind: str) -> None:
    with _LOCK:
        if case in _BUSY_CASES:
            raise HTTPException(409, f"案例 {case} 正在{kind}中，请等待当前任务结束")
        _BUSY_CASES.add(case)


def _release_case(case: str) -> None:
    with _LOCK:
        _BUSY_CASES.discard(case)


def _manifest_items() -> list[dict]:
    try:
        d = json.loads(_MANIFEST.read_text(encoding="utf-8"))
        return d.get("data", {}).get("items", []) or []
    except Exception:
        return []


def _case_dir(case: str) -> Path:
    """清单 config_name → 本地目录名（个别案例目录不同名）。"""
    alias = {"timtalk": "tim_talking", "ysjf-sjg": "nunchaku"}
    return _DEMO / alias.get(case, case)


def _slug(case: str) -> str:
    return re.sub(r"[^a-z0-9]", "", case.lower())


def _settings_duration(case_dir: Path) -> float:
    for f in sorted(case_dir.glob("*_settings.json")):
        try:
            d = json.loads(f.read_text(encoding="utf-8"))
            tracks = d.get("animTracks") or []
            for t in tracks:
                dur = float(t.get("duration") or 0)
                if dur > 0:
                    return dur
        except Exception:
            continue
    return 0.0


def _high_ply(case_dir: Path) -> Path | None:
    """返回高清档首个 .c.ply：优先 200w+sh2*，其次 80w+sh3（rocket 无 SH）。"""
    pats = ["200w+sh2*/00.c.ply", "200w+sh2*/01.c.ply", "80w+sh3/02.c.ply", "80w+sh3/00.c.ply"]
    for pat in pats:
        hit = sorted(case_dir.glob(pat))
        if hit:
            return hit[0]
    return None


def _looks_like_ply(p: Path) -> bool:
    try:
        with p.open("rb") as f:
            return f.read(4) == b"ply\n"
    except Exception:
        return False


def _source_ply(item: dict, case_dir: Path) -> Path | None:
    """解析可转码的源文件。

    1) 清单高清路径 → 本地镜像路径（覆盖 long/ 与 tim_talking 等异名目录）；
       部分案例的 ".4dv" 实际就是 PLY（magic=ply），与 .c.ply 同链可解。
    2) 回落到案例目录的标准 PLY 分段扫描。
    """
    high = str(item.get("highPlyPath") or "")
    first = high.split(",")[0].strip()
    if first and not first.startswith("http"):
        if not first.startswith("/"):
            std0 = str(item.get("plyPath") or "").split(",")[0].strip()
            base = std0.rsplit("/", 1)[0] if std0.startswith("/") else f"/4dgs/demo/{case_dir.name}"
            first = f"{base}/{first}"
        local = (_DV / first.lstrip("/")).resolve()
        try:
            local.relative_to(_DV.resolve())
        except ValueError:
            local = None  # 防目录穿越
        if local and local.exists() and _looks_like_ply(local):
            return local
    return _high_ply(case_dir)


def _known_duration(case: str, slug: str, case_dir: Path, onnx: Path) -> float:
    """时长优先级：既有转码报告 > sidecar > 案例 settings。

    既有资产的 span 是按 μT 覆盖范围定的（wedding 11s / cat 50s / timtalk 45.7s），
    与 settings 的 cameraAnim.duration 不一定相同；重建时不能悄悄改时间轴。
    """
    rep = _VERIFY / f"real4dgs-{slug}-hq-report.json"
    for f, key in ((rep, "span"), (onnx.with_suffix(".meta.json"), "duration")):
        if f.exists():
            try:
                v = float(json.loads(f.read_text(encoding="utf-8")).get(key) or 0)
                if v > 0:
                    return v
            except Exception:
                pass
    return _settings_duration(case_dir) or 30.0


def _high_kind(item: dict) -> str:
    """官方高清源的形态：ply（可转码）/ container（.4dv，需解包）/ none。"""
    high = str(item.get("highPlyPath") or "")
    if ".4dv" in high:
        return "container"
    if high:
        return "ply"
    return "none"


def _case_info(item: dict) -> dict:
    case = str(item.get("config_name") or "")
    case_dir = _case_dir(case)
    ply = _source_ply(item, case_dir)
    onnx_name = f"real4dgs-{_slug(case)}-hq.onnx"
    onnx = _MASTERS / onnx_name
    meta = None
    sidecar = onnx.with_suffix(".meta.json")
    if sidecar.exists():
        try:
            meta = json.loads(sidecar.read_text(encoding="utf-8"))
        except Exception:
            meta = None
    dur = _known_duration(case, _slug(case), case_dir, onnx) if case_dir.exists() else 0.0
    if not dur and meta:
        dur = float(meta.get("duration") or 0)
    high_list = [x.strip() for x in str(item.get("highPlyPath") or "").split(",") if x.strip()]
    # 多段官方案例：timeOption 形如 "0,5,5,5,...,45,5"（起始秒,时长 成对）。
    # 单段资产只含第一段 → 时间轴必须按「本段窗口」播；按全片时长播会把
    # 5s 的数据外推到 50s，尾部点全部消失、长 σT 点被运动甩成拖影（cat 掉头）。
    to_vals = [v.strip() for v in str(item.get("timeOption") or "").split(",") if v.strip()]
    try:
        to_durs = [float(v) for v in to_vals[1::2]]
    except ValueError:
        to_durs = []
    window = to_durs[0] if to_durs else 0.0
    total = sum(to_durs) if to_durs else 0.0
    # 段数以 timeOption 为准（new_jazz 多出 1 个未被 timeOption 覆盖的 PLY）
    seg_count = min(len(high_list), len(to_durs)) if to_durs else len(high_list)
    motion = onnx.with_suffix(".motion.bin")
    has_motion = onnx.exists() and motion.exists()
    if has_motion:
        # 窗口资产：以 ONNX sidecar 的 span 为准（构建时=本段窗口）；没有 sidecar 用 timeOption
        side_span = float(meta.get("duration") or 0) if meta else 0.0
        dur = side_span or window or dur
    # 分段流式清单（由 verify/build_4dv_sequence.py 产出）：存在则播全片。
    # 清单里段路径是相对路径（base 无关），这里补成 /engine/models/4DGS/sequences/ 前缀。
    seq_url = None
    seq_total = 0.0
    seq_error = None
    seg0_asset = f"/engine/models/4DGS/masters/{onnx_name}"
    seg0_motion = f"/engine/models/4DGS/masters/{motion.name}"
    seq_file = _SEQS / f"{_slug(case)}.json"
    if has_motion and seq_file.exists():
        try:
            mf = json.loads(seq_file.read_text(encoding="utf-8"))
            # 清单契约：v=1；至少 2 段；段路径必填。异常要显式上报，不能静默回退成"本段 5s"。
            if mf.get("v") != 1:
                raise ValueError(f"清单版本 v={mf.get('v')}（需要 v=1）")
            segs = [s for s in (mf.get("segments") or []) if s.get("asset") and s.get("motion")]
            if len(segs) < 2:
                raise ValueError(f"清单段数 {len(segs)} < 2")
            seq_url = f"/engine/models/4DGS/sequences/{_slug(case)}.json"
            seq_total = float(mf.get("duration") or 0)
            base = "/engine/models/4DGS/sequences/"
            seg0_asset = segs[0]["asset"] if segs[0]["asset"].startswith("/") else base + segs[0]["asset"]
            seg0_motion = segs[0]["motion"] if segs[0]["motion"].startswith("/") else base + segs[0]["motion"]
        except Exception as e:  # noqa: BLE001 - 目录要展示失败原因
            seq_url = None
            seq_error = str(e)
    audio_path = str(item.get("audioPath") or "")
    audio = ("/dv" + audio_path) if audio_path.startswith("/4dgs/") else audio_path
    return {
        "case": case,
        "slug": _slug(case),
        "has_source": ply is not None,
        "high_kind": _high_kind(item),
        "segments": seg_count,
        "window_seconds": window,
        "total_seconds": total or dur,
        "source_file": ply.name if ply else None,
        "source_ply": str(ply.relative_to(_PROJECT)).replace("\\", "/") if ply else None,
        "source_mb": round(ply.stat().st_size / 1048576, 1) if ply else 0,
        "onnx": onnx_name if onnx.exists() else None,
        "onnx_mb": round(onnx.stat().st_size / 1048576, 1) if onnx.exists() else 0,
        "motion": f"/engine/models/4DGS/masters/{motion.name}" if has_motion else None,
        "sequence": seq_url,
        "sequence_error": seq_error,
        "meta": meta,
        "duration": seq_total or dur,
        "official_url": f"https://www.4dv.ai/viewer/{case}?nowheel&lang=en&showdemo=4dv",
        "audio": audio,
        "play_url": (
            (
                f"/engine/?asset={seg0_asset}&motion={seg0_motion}&duration={seq_total:g}&window={window:g}&seq={seq_url}&orbit=0&name={case}"
                if seq_url else
                f"/engine/?asset=/engine/models/4DGS/masters/{onnx_name}&duration={dur or 8}&orbit=0&name={case}"
                + (f"&motion=/engine/models/4DGS/masters/{motion.name}" if has_motion else "")
            )
            + (f"&audio={quote(audio, safe='')}" if audio else "")
            if onnx.exists() else None
        ),
        "poster": item.get("posterPath") or "",
    }


@router.get("/real4dgs/cases")
def list_cases() -> dict:
    items = [it for it in _manifest_items() if it.get("config_name")]
    return {"items": [_case_info(it) for it in items]}


class FetchBody(BaseModel):
    case: str
    quality: str = "hq"


class BuildBody(BaseModel):
    case: str


def _new_job(kind: str, case: str) -> dict:
    job = {
        "id": uuid.uuid4().hex[:12],
        "kind": kind,
        "case": case,
        "status": "running",
        "started_at": time.time(),
        "log": deque(maxlen=300),
        "rc": None,
    }
    with _LOCK:
        _JOBS[job["id"]] = job
    return job


def _run(job: dict, argv: list[str]) -> None:
    try:
        job["log"].append("$ " + " ".join(argv))
        proc = subprocess.Popen(
            argv,
            cwd=str(_PROJECT),
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
        )
        assert proc.stdout is not None
        for line in proc.stdout:
            job["log"].append(line.rstrip()[:400])
        rc = proc.wait()
        job["rc"] = rc
        job["status"] = "done" if rc == 0 else "error"
    except Exception as e:  # noqa: BLE001
        job["log"].append(f"EXC {e}")
        job["status"] = "error"
    finally:
        job["ended_at"] = time.time()


def _count_parts(case_dir: Path) -> tuple[int, int]:
    if not case_dir.exists():
        return (0, 0)
    files = [p for p in case_dir.rglob("*.c.ply*")]
    return (len(files), sum(1 for p in files if p.name.endswith(".part")))


@router.post("/real4dgs/fetch")
def fetch_case(body: FetchBody) -> dict:
    allowed = {it.get("config_name") for it in _manifest_items()}
    if body.case not in allowed:
        raise HTTPException(400, f"case 不在官方清单白名单: {body.case}")
    if body.quality not in ("hq", "std"):
        raise HTTPException(400, "quality 只能是 hq / std")
    _claim_case(body.case, "下载")
    job = _new_job("fetch", body.case)
    argv = [
        str(_PY), str(_DV / "tools" / "fetch_demo_cases.py"),
        "--cases", body.case, "--quality", body.quality,
        "--workers", "4", "--conns", "12", "--include-audio",
    ]
    def run_fetch() -> None:
        try:
            _run(job, argv)
        finally:
            _release_case(body.case)

    threading.Thread(target=run_fetch, daemon=True).start()
    return {"job": job["id"]}


@router.post("/real4dgs/build")
def build_case(body: BuildBody) -> dict:
    allowed = {it.get("config_name") for it in _manifest_items()}
    if body.case not in allowed:
        raise HTTPException(400, f"case 不在官方清单白名单: {body.case}")
    case_dir = _case_dir(body.case)
    item = next((it for it in _manifest_items() if it.get("config_name") == body.case), {})
    ply = _source_ply(item, case_dir)
    if not ply and _high_kind(item) == "container":
        raise HTTPException(409, "该案例高清是 .4dv 容器且尚未下载 / 不是 PLY 内核；请先 fetch")
    if not ply:
        raise HTTPException(409, "高清源未下载完成，请先 fetch")
    dur = _known_duration(body.case, _slug(body.case), case_dir, _MASTERS / f"real4dgs-{_slug(body.case)}-hq.onnx")
    slug = _slug(body.case)
    npz = _OUT / f"hq-{body.case}.npz"
    onnx = _MASTERS / f"real4dgs-{slug}-hq.onnx"
    _claim_case(body.case, "构建")
    job = _new_job("build", body.case)

    def chain() -> None:
        _run(job, [
            str(_PY), "verify/decode_4dv_ply.py", str(ply.relative_to(_PROJECT)).replace("\\", "/"),
            "--out", str(npz.relative_to(_PROJECT)).replace("\\", "/"),
            "--report", str((_VERIFY / f"hq-{slug}-decode.json").relative_to(_PROJECT)).replace("\\", "/"),
        ])
        if job["status"] != "done":
            return
        # 多段官方案例（除 rocket 静态场景外）：本段真实时长 = timeOption 第一段窗口。
        # 先裁掉跨段脏尾（μT 负值/越窗、σT 大到数万秒），再按 native4d 导出：
        # ONNX 只做静态基准 + motion.bin 由 GPU 求值（免逐帧推理，seek 只写 uniform）。
        high_list = [x.strip() for x in str(item.get("highPlyPath") or "").split(",") if x.strip()]
        to_vals = [v.strip() for v in str(item.get("timeOption") or "").split(",") if v.strip()]
        try:
            to_durs = [float(v) for v in to_vals[1::2]]
        except ValueError:
            to_durs = []
        window = to_durs[0] if to_durs else 0.0
        windowed = len(high_list) > 1 and window > 0 and body.case != "rocket"
        export_npz = npz
        sh_missing = False
        try:
            sc0 = json.loads((_VERIFY / f"hq-{slug}-decode.json").read_text(encoding="utf-8"))["selfcheck"]
            sh_missing = "sh_rest_shape" not in sc0
        except Exception:
            pass
        if windowed:
            win_npz = _OUT / f"{slug}-win.npz"
            job["status"] = "running"
            _run(job, [
                str(_PY), "verify/clip_window_npz.py",
                "--npz", str(npz.relative_to(_PROJECT)).replace("\\", "/"),
                "--out", str(win_npz.relative_to(_PROJECT)).replace("\\", "/"),
                "--t0", "0", "--t1", str(window), "--sigma-max", "0.6", "--n", "800000",
            ])
            if job["status"] != "done":
                return
            export_npz = win_npz
            job["log"].append(f"window clip: 0..{window}s (共 {sum(to_durs):.1f}s / {len(high_list)} 段)")
            span, start = window, 0.0
        else:
            # 单段/静态场景：时间跨度取解码 μT 区间（settings 的 cameraAnim.duration 可能是整条长案例）
            span, start = _known_duration(body.case, slug, case_dir, onnx), 0.0
            try:
                sc = json.loads((_VERIFY / f"hq-{slug}-decode.json").read_text(encoding="utf-8"))["selfcheck"]
                lo, hi = (float(v) for v in sc["muT_range"])
                if hi > lo:
                    span, start = hi - lo, lo
                    job["log"].append(f"span from muT_range: {start:.3f}..{hi:.3f} ({span:.2f}s)")
            except Exception:
                pass
        job["status"] = "running"
        cmd = [
            str(_PY), "verify/make_real4dgs_onnx.py",
            "--npz", str(export_npz.relative_to(_PROJECT)).replace("\\", "/"),
            "--out", str(onnx.relative_to(_PROJECT)).replace("\\", "/"),
            "--n", "800000", "--span", str(span), "--start", str(start),
            "--max-scale", "0.05", "--dt-clamp", "100", "--opacity-gain", "1.2",
            "--report", str((_VERIFY / f"real4dgs-{slug}-hq-report.json").relative_to(_PROJECT)).replace("\\", "/"),
        ]
        if windowed:
            cmd += ["--native4d", "--compact-color",
                    "--motion-out", str(onnx.with_suffix(".motion.bin").relative_to(_PROJECT)).replace("\\", "/")]
        _run(job, cmd)
        # 全片流式：同一任务链继续产出 sequences/<slug>/ 与清单（失败只影响清单，不影响本段资产）
        if job["status"] == "done" and windowed:
            job["status"] = "running"
            seq_cmd = [str(_PY), "verify/build_4dv_sequence.py", "--case", body.case]
            if sh_missing:
                seq_cmd += ["--sh-source", "none"]
            _run(job, seq_cmd)

    def run_chain() -> None:
        try:
            chain()
        finally:
            _release_case(body.case)

    threading.Thread(target=run_chain, daemon=True).start()
    return {"job": job["id"]}


@router.get("/real4dgs/jobs/{job_id}")
def job_status(job_id: str) -> dict:
    job = _JOBS.get(job_id)
    if not job:
        raise HTTPException(404, "job 不存在（后端重启后内存任务会丢失）")
    items = {it.get("config_name"): it for it in _manifest_items()}
    info = _case_info(items[job["case"]]) if job["case"] in items else None
    return {
        "id": job["id"], "kind": job["kind"], "case": job["case"],
        "status": job["status"], "rc": job["rc"],
        "elapsed": round(time.time() - job["started_at"], 1),
        "log": list(job["log"])[-60:],
        "case_info": info,
    }
