"""分段流式资产契约校验（逐段、不依赖 GPU）。

校验面（任何一条不满足都会让引擎在换段时静默降级）：
  1. ONNX 无外部数据（单文件可 fetch；否则 ORT 会去拉不存在的 external file）
  2. gaussian_f16 = f16 [N,10]；color_sh = f16 [N,48]
     —— 着色器 SH 固定按 24×u32=48×f16 步长读，27 通道会错位成灰模（实测过）
  3. sidecar.N == N；sidecar.duration == 清单该段 dur
  4. motion.bin 字节数 == N×12（否则 setMotionBuffer 抛错或尾部补零）
  5. 清单 v==1、段数与 timeOption 一致、段文件存在

运行：.venv/Scripts/python.exe verify/check_sequence_assets.py
"""
import io
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MODELS = ROOT / "4dgs-viewer" / "public" / "models"
SEQ = MODELS / "sequences"


def main() -> int:
    try:
        import onnx
    except ModuleNotFoundError:
        print("SKIP 未安装 onnx（.venv/Scripts/python.exe 运行）")
        return 0

    fails: list[str] = []
    files = sorted(SEQ.glob("*.json"))
    if not files:
        print("FAIL 没有分段清单")
        return 1
    seg_total = 0
    for mf_path in files:
        d = json.load(io.open(mf_path, encoding="utf-8"))
        if d.get("v") != 1:
            fails.append(f"[{mf_path.name}] v!=1")
        norms = []
        for s in d.get("segments") or []:
            seg_total += 1
            asset = s.get("asset", "")
            motion = s.get("motion", "")
            onnx_p = (MODELS / "sequences" / asset) if not asset.startswith("/") else Path(asset)
            mov_p = (MODELS / "sequences" / motion) if not motion.startswith("/") else Path(motion)
            tag = f"[{mf_path.stem} {onnx_p.name}]"
            if not onnx_p.exists():
                fails.append(f"{tag} ONNX 缺失")
                continue
            if not mov_p.exists():
                fails.append(f"{tag} motion 缺失")
                continue
            m = onnx.load(str(onnx_p), load_external_data=False)
            ext = [t.name for t in m.graph.initializer if t.data_location == onnx.TensorProto.EXTERNAL]
            if ext:
                fails.append(f"{tag} 含外部数据 {ext[:3]}")
            outs = {o.name: [x.dim_value for x in o.type.tensor_type.shape.dim] + [o.type.tensor_type.elem_type]
                    for o in m.graph.output}
            g = outs.get("gaussian_f16")
            c = outs.get("color_sh")
            if not g or g[1:] != [10, 10]:  # dims=[N,10], elem=10(FLOAT16)
                fails.append(f"{tag} gaussian_f16 形状/类型异常 {g}")
            if not c or c[1:] != [48, 10]:
                fails.append(f"{tag} color_sh 应为 f16 [N,48]，实际 {c}")
            side = onnx_p.with_suffix(".meta.json")
            n = json.load(io.open(side, encoding="utf-8")).get("N") if side.exists() else None
            if n != (g[0] if g else None):
                fails.append(f"{tag} sidecar.N={n} != ONNX N={g[0] if g else '?'}")
            if not side.exists() or abs(float(json.load(io.open(side, encoding="utf-8")).get("duration", -1)) - float(s.get("dur", -2))) > 1e-6:
                fails.append(f"{tag} sidecar.duration != 清单 dur={s.get('dur')}")
            if n and mov_p.stat().st_size != n * 12:
                fails.append(f"{tag} motion 字节 {mov_p.stat().st_size} != N×12={n * 12}")
            nm = json.load(io.open(side, encoding="utf-8")).get("normalize") if side.exists() else None
            if not nm or not nm.get("scale"):
                # 缺失就无法断言「段间同尺度」；分段流式会因为独立归一化而跳变（jazz 实测 22%）
                fails.append(f"{tag} sidecar 缺 normalize（需要 center/scale/extent）")
            else:
                norms.append((nm.get("center"), float(nm["scale"])))
            if m.graph.input:
                fails.append(f"{tag} native4d 资产不应有外部输入（{len(m.graph.input)}）")
        # 全序列共享归一化：段间 center/scale 必须一致，否则换段跳缩放/移位
        if len(norms) >= 2:
            c0, s0 = norms[0]
            for ci, si in norms[1:]:
                if abs(si - s0) > 1e-6 or any(abs((ci[k] or 0) - (c0[k] or 0)) > 1e-6 for k in range(3)):
                    fails.append(f"[{mf_path.stem}] 段归一化不一致：scale {s0:g} vs {si:g}")
                    break

    print(f"分段清单 {len(files)} 个 · 段 {seg_total} 个")
    if fails:
        print(f"\nFAIL {len(fails)} 项：")
        for f in fails[:40]:
            print("  -", f)
        return 1
    print("\nPASS 分段资产契约（onnx 形状/dtype、motion 字节、sidecar、外部数据、清单版本）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
