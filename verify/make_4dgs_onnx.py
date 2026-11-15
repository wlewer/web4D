"""
生成 Visionary「Gaussian Generator 契约」的 4DGS ONNX 资产（免训练）。

契约（与 vendors/Visionary/src/ONNX/onnx_gpu_io.ts 对齐）：
  输入  time          float32[1]       归一化时间 0..1
  输出  gaussian_f16  float16[N,10]    [px,py,pz,opacity, m00,m01,m02,m11,m12,m22]
        color_sh      float16[N,48]    SH 系数（前 3 项为 DC）
        num_points    int32[1]

时间演化由 ONNX 图内 Sin/Cos + 广播算术完成：
  pos(t) = BASE + AMP_S * sin(2*pi*t) + AMP_C * cos(2*pi*t)
即每个高斯基元沿一条闭合椭圆轨道运动 —— 这是显式的时空（4D）高斯表示，
无需训练、无需 Python 运行时、由浏览器 WebGPU 每帧推理生成。

用法：
  python make_4dgs_onnx.py --out <path.onnx> --n 24000 --variant trig
"""
import argparse
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

SH_C0 = 0.28209479177387814


def build_scene(n: int):
    """构造一个随时间旋转的多层环带高斯雕塑。"""
    rng = np.random.default_rng(20261115)
    i = np.arange(n, dtype=np.float64)
    theta = (i / n) * 2.0 * np.pi * 9.0          # 螺旋
    ring = (np.arange(n) % 7).astype(np.float64)
    phase = ring * 0.7 + theta * 0.35

    r = 0.55 + 0.115 * ring + 0.035 * np.sin(theta * 3.0)
    x0 = r * np.cos(theta)
    y0 = (ring - 3.0) * 0.155 + 0.055 * np.sin(theta * 2.0)
    z0 = r * np.sin(theta)

    # 绕 Y 轴闭合旋转 + 各环差速垂直波动
    base = np.stack([np.zeros(n), y0, np.zeros(n)], axis=1)
    amp_c = np.stack([x0, 0.06 * np.cos(phase), z0], axis=1)
    amp_s = np.stack([-z0, 0.10 * np.sin(phase), x0], axis=1)

    # 各向同性协方差（对角 s^2）
    s = 0.0035 + 0.0015 * rng.random(n)
    cov6 = np.zeros((n, 6), dtype=np.float32)
    cov6[:, 0] = s ** 2
    cov6[:, 3] = s ** 2
    cov6[:, 5] = s ** 2

    op = (0.26 + 0.22 * rng.random(n)).astype(np.float32).reshape(n, 1)

    # 彩虹配色：HSV -> RGB，再换算成 3DGS 的 SH DC
    hue = (theta / (2 * np.pi) + ring * 0.09) % 1.0
    c = 0.85
    hp = hue * 6.0
    X = np.clip(1.0 - np.abs(hp % 2.0 - 1.0), 0, 1)
    rgb = np.zeros((n, 3), dtype=np.float64)
    masks = [
        (hp >= 0) & (hp < 1), (hp >= 1) & (hp < 2), (hp >= 2) & (hp < 3),
        (hp >= 3) & (hp < 4), (hp >= 4) & (hp < 5), (hp >= 5) & (hp < 6),
    ]
    triples = [(c, X, 0), (X, c, 0), (0, c, X), (0, X, c), (X, 0, c), (c, 0, X)]
    for m, (a, b, d) in zip(masks, triples):
        rgb[m, 0] = np.broadcast_to(a, n)[m]
        rgb[m, 1] = np.broadcast_to(b, n)[m]
        rgb[m, 2] = np.broadcast_to(d, n)[m]
    rgb = 0.25 + 0.72 * rgb

    color = np.zeros((n, 48), dtype=np.float32)
    color[:, 0:3] = ((rgb - 0.5) / SH_C0).astype(np.float32)

    return {
        "BASE": base.astype(np.float32),
        "AMP_S": amp_s.astype(np.float32),
        "AMP_C": amp_c.astype(np.float32),
        "OP": op,
        "COV6": cov6,
        "COLOR": color,
        # 颜色随时间轻微脉动，保证输出不是纯常量（避免被图优化折叠）
        "COLOR_AMP": (np.tile(np.array([0.020, 0.010, 0.020], np.float32), (n, 16))
                      * (rgb.reshape(n, 1, 3).repeat(16, axis=1).reshape(n, 48))).astype(np.float32),
    }


def f32(name, arr):
    return numpy_helper.from_array(np.asarray(arr, dtype=np.float32), name=name)


def build_graph(n: int, variant: str):
    d = build_scene(n)
    inits = [
        f32("TWO_PI", [2.0 * np.pi]),
        f32("BASE", d["BASE"]),
        f32("AMP_S", d["AMP_S"]),
        f32("AMP_C", d["AMP_C"]),
        f32("OP", d["OP"]),
        f32("COV6", d["COV6"]),
        f32("COLOR", d["COLOR"]),
        f32("COLOR_AMP", d["COLOR_AMP"]),
        f32("ZERO_F", [0.0]),
        numpy_helper.from_array(np.array([n], dtype=np.int32), "NUM"),
        numpy_helper.from_array(np.array([0], dtype=np.int32), "NUM_ZERO"),
    ]

    nodes = []
    if variant == "trig":
        nodes += [
            helper.make_node("Mul", ["time", "TWO_PI"], ["ang"]),
            helper.make_node("Sin", ["ang"], ["s"]),
            helper.make_node("Cos", ["ang"], ["c"]),
        ]
    else:  # linear 兜底：只用 Mul/Add，覆盖最保守的 WebGPU EP
        nodes += [
            helper.make_node("Mul", ["time", "TWO_PI"], ["ang"]),
            helper.make_node("Identity", ["ang"], ["s"]),
            helper.make_node("Sub", ["ZERO_F", "ZERO_F"], ["c"]),
        ]

    nodes += [
        helper.make_node("Mul", ["AMP_S", "s"], ["ps"]),
        helper.make_node("Mul", ["AMP_C", "c"], ["pc"]),
        helper.make_node("Add", ["BASE", "ps"], ["pos1"]),
        helper.make_node("Add", ["pos1", "pc"], ["pos"]),
        helper.make_node("Concat", ["pos", "OP", "COV6"], ["gauss_f32"], axis=1),
        helper.make_node("Cast", ["gauss_f32"], ["gaussian_f16"], to=TensorProto.FLOAT16),
        helper.make_node("Mul", ["COLOR_AMP", "s"], ["color_delta"]),
        helper.make_node("Add", ["COLOR", "color_delta"], ["color_f32"]),
        helper.make_node("Cast", ["color_f32"], ["color_sh"], to=TensorProto.FLOAT16),
        helper.make_node("Add", ["NUM", "NUM_ZERO"], ["num_points"]),
    ]

    graph = helper.make_graph(
        nodes, "web4d_4dgs_generator",
        [helper.make_tensor_value_info("time", TensorProto.FLOAT, [1])],
        [
            helper.make_tensor_value_info("gaussian_f16", TensorProto.FLOAT16, [n, 10]),
            helper.make_tensor_value_info("color_sh", TensorProto.FLOAT16, [n, 48]),
            helper.make_tensor_value_info("num_points", TensorProto.INT32, [1]),
        ],
        initializer=inits,
    )
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)])
    model.ir_version = 9
    model.producer_name = "web4D / 4DGS asset generator"
    onnx.checker.check_model(model)
    return model


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--n", type=int, default=24000)
    ap.add_argument("--variant", choices=["trig", "linear"], default="trig")
    args = ap.parse_args()

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    model = build_graph(args.n, args.variant)
    onnx.save(model, str(out))
    print(f"saved: {out}  {out.stat().st_size/1024/1024:.2f} MB  N={args.n} variant={args.variant}")


if __name__ == "__main__":
    main()
