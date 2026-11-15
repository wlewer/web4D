"""下载 CPU 深度模型（Depth Anything V2 Small，ONNX quantized）。"""
from __future__ import annotations

from pathlib import Path
from urllib.request import urlretrieve

URL = (
    "https://hf-mirror.com/onnx-community/depth-anything-v2-small/"
    "resolve/main/onnx/model_quantized.onnx"
)
DEST = Path(__file__).resolve().parents[1] / "models" / "depth" / "depth-anything-v2-small-quantized.onnx"


def main() -> None:
    DEST.parent.mkdir(parents=True, exist_ok=True)
    if DEST.is_file() and DEST.stat().st_size > 1_000_000:
        print(f"exists: {DEST} ({DEST.stat().st_size} bytes)")
        return
    print(f"downloading {URL}\n-> {DEST}")
    urlretrieve(URL, DEST)
    print(f"done: {DEST.stat().st_size} bytes")


if __name__ == "__main__":
    main()
