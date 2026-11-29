"""离线投影预览：不依赖 WebGPU，用自研引擎同款相机把 4DGS ONNX 画成 PNG。

用途：沙箱无 GPU 时验证「资产是否完整、朝向是否正确、归一化是否合理」。
相机参数与 4dgs-viewer 保持一致：
  eye=(0,1.2,4.2) target=(0,0,0) up=(0,1,0)
  水平 FOV 45°，aspect 16:9 → 垂直 FOV = 45/aspect（见 camera-manager.ts:43-56）

用法：
  python verify/render_onnx_preview.py --onnx X.onnx --t 0.0 --out preview.png
"""
import argparse
import math

import numpy as np
import onnxruntime as ort
from PIL import Image

SH_C0 = 0.28209479177387814


def look_at_basis(eye, target, up):
    f = target - eye
    f = f / np.linalg.norm(f)          # 前向 (+Z 相机空间)
    s = np.cross(f, up)
    s = s / np.linalg.norm(s)          # 右
    u = np.cross(s, f)                 # 上
    return s, u, f


def project(pos, eye, s, u, f, tan_x, tan_y, W, H):
    rel = pos - eye
    zc = rel @ f
    xc = rel @ s
    yc = rel @ u
    ok = zc > 1e-3
    zc_safe = np.where(ok, zc, 1.0)
    nx = xc / (zc_safe * tan_x)
    ny = yc / (zc_safe * tan_y)
    px = ((nx * 0.5 + 0.5) * W).astype(np.int32)
    py = ((1.0 - (ny * 0.5 + 0.5)) * H).astype(np.int32)
    inside = ok & (px >= 0) & (px < W) & (py >= 0) & (py < H)
    return px, py, inside, zc


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--onnx", required=True)
    ap.add_argument("--t", type=float, default=0.0, help="归一化时间 0..1")
    ap.add_argument("--out", required=True)
    ap.add_argument("--width", type=int, default=960)
    ap.add_argument("--height", type=int, default=540)
    ap.add_argument("--eye", default="0,1.2,4.2")
    ap.add_argument("--target", default="0,0,0")
    ap.add_argument("--fov", type=float, default=45.0, help="水平 FOV（度）")
    ap.add_argument("--gain", type=float, default=0.32,
                    help="曝光增益；密集场景（婚礼）建议 0.06~0.12 否则过曝成白块")
    ap.add_argument("--model-opencv", action="store_true",
                    help="复刻引擎 GaussianModel 的 opencvCorrection：pos=(x,-y,-z)，"
                         "对应 model 矩阵 diag(1,-1,-1)（绕 X 轴 180°）")
    ap.add_argument("--flip-y", action="store_true",
                    help="复刻引擎默认 fix=auto 的上下镜像 diag(1,-1,1)"
                         "（web4d-boot.ts FIX_TABLE.auto）。取证时务必加上，"
                         "否则离线图是倒立的，容易把朝向误判成资产缺陷")
    a = ap.parse_args()

    W, H = a.width, a.height
    aspect = W / H
    eye = np.array([float(v) for v in a.eye.split(",")], dtype=np.float64)
    target = np.array([float(v) for v in a.target.split(",")], dtype=np.float64)
    s, u, f = look_at_basis(eye, target, np.array([0.0, 1.0, 0.0]))
    tan_x = math.tan(math.radians(a.fov) / 2.0)
    tan_y = math.tan(math.radians(a.fov / aspect) / 2.0)

    sess = ort.InferenceSession(a.onnx, providers=["CPUExecutionProvider"])
    # native4d 资产把 time 烘成常量 initializer（适配引擎 staticInference 的空 feeds），
    # 此时模型没有输入，只能空跑一次拿到静态基准。
    ins = sess.get_inputs()
    feeds = {ins[0].name: np.array([a.t], dtype=np.float32)} if ins else {}
    if not ins:
        print("（该模型无输入：native4d 静态基准，忽略 --t）")
    g, sh, _num = sess.run(None, feeds)
    g = g.astype(np.float32)
    sh = sh.astype(np.float32)

    pos = g[:, :3].astype(np.float64)
    if a.model_opencv:
        # shader: xyz = uModel.model * pos，模型矩阵为 diag(1,-1,-1)
        pos = pos * np.array([1.0, -1.0, -1.0])
    if a.flip_y:
        # 引擎默认 fix=auto：FIX_TABLE.auto.mat = diag(1,-1,1)
        pos = pos * np.array([1.0, -1.0, 1.0])
    op = g[:, 3].astype(np.float64)
    rgb = np.clip(sh[:, :3] * SH_C0 + 0.5, 0.0, 1.0)

    vis = op > 0.02
    pos, op, rgb = pos[vis], op[vis], rgb[vis]
    px, py, inside, _zc = project(pos, eye, s, u, f, tan_x, tan_y, W, H)
    px, py, op, rgb = px[inside], py[inside], op[inside], rgb[inside]
    print(f"t={a.t}  可见 {int(vis.sum())}  投影落在画面内 {len(px)}")

    if len(px) == 0:
        Image.new("RGB", (W, H), (0, 0, 0)).save(a.out)
        print("画面为空（相机未覆盖该资产）")
        return

    canvas = np.zeros((H, W, 3), dtype=np.float64)
    for dx in (0, 1):
        for dy in (0, 1):
            xx = np.clip(px + dx, 0, W - 1)
            yy = np.clip(py + dy, 0, H - 1)
            np.add.at(canvas, (yy, xx), rgb * op[:, None])
    # 轻微模糊 + tone map，接近 splat 的柔和观感
    k = np.array([1.0, 2.0, 1.0]) / 4.0
    for _ in range(2):
        canvas = (np.stack([np.apply_along_axis(lambda r: np.convolve(r, k, "same"), 1, canvas[:, :, c])
                            for c in range(3)], axis=-1))
        canvas = (np.stack([np.apply_along_axis(lambda r: np.convolve(r, k, "same"), 0, canvas[:, :, c])
                            for c in range(3)], axis=-1))
    img = np.clip(canvas * a.gain, 0, 1) ** (1 / 1.6)
    Image.fromarray((img * 255).astype(np.uint8)).save(a.out)
    print("saved", a.out)


if __name__ == "__main__":
    main()
