# -*- coding: utf-8 -*-
"""
把 Gracia 官方 demo 的 5 套流式资产全部镜像到本地（仅本机技术研究）。

与老 fetch_stream.py 的区别：
  - 从 demos.all.json 现读全部 5 个 streamingId（不再手写 Fashion 一个）；
  - chunk URL 现取 `GET {BASE}/chunks?indexes=...`（token 服务器实时签发），
    不再依赖预存的 verify/gracia_chunk_urls.json；
  - 4 MiB Range 分片 + .part 断点续传 + 声明长度校验（web4D 慢链路铁律）。

合规：资产版权归 Gracia.ai，**仅本机技术验证**，不得商用 / 再分发 / 提交公开仓库。

用法：
    python tools/fetch_all_demos.py --list                    # 只列清单
    python tools/fetch_all_demos.py --labels Cycling Singer   # 下载指定 demo
    python tools/fetch_all_demos.py                           # 全部 5 个
"""
from __future__ import annotations

import argparse
import json
import os
import ssl
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEMOS = ROOT / "demos.all.json"
TOKEN_FILE = ROOT / "tools" / "view_token.txt"
CHUNK = 4 * 1024 * 1024
CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE


def token() -> str:
    # token 从本地独立文件读，不硬编码进脚本（与老 fetch_stream.py 的进步）
    return TOKEN_FILE.read_text(encoding="utf-8").strip()


def headers() -> dict:
    return {"X-VIEW-TOKEN": token(), "User-Agent": "Mozilla/5.0",
            "Referer": "https://demo.gracia.ai/"}


def get(url: str, extra: dict | None = None, timeout: int = 45) -> bytes:
    h = dict(headers())
    if extra:
        h.update(extra)
    req = urllib.request.Request(url, headers=h)
    with urllib.request.urlopen(req, timeout=timeout, context=CTX) as r:
        return r.read()


def remote_size(url: str) -> int:
    data = get(url, {"Range": "bytes=0-0"})
    req = urllib.request.Request(url, headers={**headers(), "Range": "bytes=0-0"})
    with urllib.request.urlopen(req, timeout=45, context=CTX) as r:
        cr = r.headers.get("Content-Range", "")
    if "/" not in cr:
        raise RuntimeError(f"无 Content-Range：{cr!r}（无法续传）")
    return int(cr.rsplit("/", 1)[1])


def fetch_url(url: str, target: Path) -> tuple[int, str]:
    total = remote_size(url)
    if target.exists() and target.stat().st_size == total:
        return total, "skip"
    part = target.with_name(target.name + ".part")
    done = part.stat().st_size if part.exists() else 0
    if done > total:
        part.unlink()
        done = 0
    if done:
        print(f"    resume {target.name} {done}/{total}", flush=True)
    with open(part, "ab" if done else "wb") as f:
        while done < total:
            end = min(done + CHUNK - 1, total - 1)
            buf = None
            last = None
            for attempt in range(4):
                try:
                    buf = get(url, {"Range": f"bytes={done}-{end}"})
                    last = None
                    break
                except Exception as e:
                    last = e
                    time.sleep(1.5 * (attempt + 1))
            if last or not buf:
                raise RuntimeError(f"{target.name} @ {done}-{end}：{last or '空片'}")
            f.write(buf)
            f.flush()
            os.fsync(f.fileno())
            done += len(buf)
    if part.stat().st_size != total:
        raise RuntimeError(f"{target.name} 长度不符 {part.stat().st_size}!={total}")
    part.replace(target)
    return total, "ok"


def fetch_demo(item: dict) -> tuple[str, int, int, list[str]]:
    sid = item["streamingId"]
    label = item["label"]
    base = f"https://market.gracia.ai/api/v1/streaming/content/{sid}"
    out = ROOT / "stream" / sid
    (out / "chunks").mkdir(parents=True, exist_ok=True)
    errors: list[str] = []

    # metadata
    meta_path = out / "metadata.json"
    if not meta_path.exists():
        meta = json.loads(get(base))
        audio_url = meta.get("audioFileLink")
        meta["audioFileLink"] = f"/stream/{sid}/audio.wav"
        meta_path.write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    else:
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
    audio_url = meta.get("audioFileLink", "")

    # header
    header_path = out / "header.json"
    if not header_path.exists():
        header_path.write_bytes(get(base + "/header"))

    # 探测 chunk 数：逐个取（批量 indexes 在 >=24 时服务端返回 400，不能按批枚举）。
    # 连续 2 次空响应才判定结束，容忍单次网络抖动。
    urls: dict[int, str] = {}
    misses = 0
    for i in range(0, 128):
        try:
            arr = json.loads(get(f"{base}/chunks?indexes={i}"))
        except Exception:
            misses += 1
            if misses >= 2:
                break
            continue
        if not arr:
            misses += 1
            if misses >= 2:
                break
            continue
        misses = 0
        urls[i] = arr[0]

    tasks: list[tuple[str, Path, str]] = []
    for i, u in sorted(urls.items()):
        tasks.append((u, out / "chunks" / f"{i}.bin", f"chunk {i}"))
    if audio_url and audio_url.startswith("http"):
        tasks.append((audio_url, out / "audio.wav", "audio"))

    got = 0
    for i, (url, target, name) in enumerate(tasks):
        # chunk URL 带短时签名，一次取全部会在慢链路下陆续 403。
        # 每个 chunk 下载前重新向服务端签一条新 URL（失败时最多重签 2 次）。
        for attempt in range(3):
            try:
                fresh = json.loads(get(f"{base}/chunks?indexes={i}"))[0]
                size, status = fetch_url(fresh, target)
                got += size if status == "ok" else 0
                if status == "ok":
                    print(f"  [{label}] {name}: {size / 1048576:.1f} MiB", flush=True)
                break
            except Exception as e:
                if attempt == 2:
                    errors.append(f"{label} {name}: {e}")
                else:
                    time.sleep(2 * (attempt + 1))

    return label, len(tasks), got, errors


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--labels", nargs="*", help="只下载指定 label，默认全部")
    ap.add_argument("--list", action="store_true")
    a = ap.parse_args()
    demos = json.loads(DEMOS.read_text(encoding="utf-8"))
    if a.labels:
        demos = [d for d in demos if d["label"] in a.labels]
    if not demos:
        print("没有匹配的 demo", file=sys.stderr)
        return 2

    print(f"Gracia demo：{[d['label'] for d in demos]} · token 已读 · 源 market.gracia.ai")
    if a.list:
        for d in demos:
            print(f"  {d['label']:10s} {d['streamingId']}")
        return 0

    all_errors: list[str] = []
    total = 0
    for d in demos:
        label, count, got, errors = fetch_demo(d)
        total += got
        all_errors += errors
        print(f"[{label}] 完成 {count} 项，新增 {got / 1048576:.1f} MiB，错误 {len(errors)}", flush=True)

    for e in all_errors:
        print("ERR", e, file=sys.stderr)
    print(f"\n总新增 {total / 1048576:.1f} MiB · 错误 {len(all_errors)}")
    return 1 if all_errors else 0


if __name__ == "__main__":
    sys.exit(main())
