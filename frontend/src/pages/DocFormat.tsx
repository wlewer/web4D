import { ArrowLeft } from "lucide-react";
import { Link } from "react-router-dom";

/**
 * 资料 · 格式与调用（原资产实验室 ③ 页签）。
 * 保留格式矩阵与一键案例入口；内容随资产现状更新（12 个 4DV 案例已转 ONNX+motion 分段流式）。
 */
export default function DocFormat() {
  return (
    <div className="mx-auto max-w-6xl">
      <div className="flex flex-wrap items-center gap-2">
        <Link to="/wall" className="flex items-center gap-1 rounded-lg border border-white/10 px-2.5 py-1.5 text-xs text-mist-200 hover:bg-white/5">
          <ArrowLeft size={13} /> 作品墙
        </Link>
        <h1 className="text-2xl font-semibold neon-text">格式与调用 · 能渲哪些、怎么一键点开</h1>
      </div>
      <p className="mt-2 text-sm leading-relaxed text-mist-200">
        主画布（自研 WebGPU）渲染<b className="text-emerald-300">高斯类</b>格式；<b>glTF/GLB 网格</b>在「资产实验室」用 Three.js 渲染；
        原厂私有流（4DV /dv、Gracia /gracia）只做 iframe 兜底。真实 WebGPU 效果需桌面 Chrome。
      </p>

      <div className="mt-4 overflow-x-auto rounded-xl border border-white/5">
        <table className="w-full text-left text-xs">
          <thead className="bg-white/5 text-mist-200">
            <tr>{["格式", "资产类型", "渲染引擎", "动态能力", "内置案例", "怎么调用"].map((h) => <th key={h} className="whitespace-nowrap px-3 py-2 font-medium">{h}</th>)}</tr>
          </thead>
          <tbody className="text-mist-200">
            {[
              [".onnx（自研 4DGS 契约）", "4DGS · 高斯", "主画布 · WebGPU", "真 4D（motion + μT/σT 门控）", "12 个 4DV 案例（9 个已分段流式）", "作品墙点开 / ?model= / ?seq="],
              [".4dgs（自有容器）", "4DGS · 高斯", "主画布 · WebGPU", "真 4D（静态基准 + 运动学单文件）", "native4d-wedding 40 万点", "拖入主画布 / ?model=c4d"],
              [".ply / .splat / .spz / .sog / .ksplat", "静态 3DGS · 高斯", "主画布 · WebGPU", "无时间维（不是 4D）", "8 点微型样本（真实采集案例待补）", "拖入主画布 dropZone"],
              ["glTF / GLB（骨骼 / morph）", "网格动画 · 非高斯", "实验室 · Three.js", "关键帧动画（不是 4DGS）", "15 个 Khronos 官方案例", "资产实验室点海报"],
              ["帧序列 / 视频", "2D 图片 · 非 3D 非高斯", "Player · Canvas 2D", "双轴时钟驱动", "Player 渲染源", "打开「4D 播放器」"],
              [".c.ply（4DV 官方分段）", "4DGS · 高斯", "原厂播放器 /dv", "真逐点运动（motion + σT）", "cat/timtalk/wedding/dance_color 等 12 例", "/dv/viewer/<case>"],
              [".mint（Gracia v6 / rigel v4）", "4DGS · 私有编码（闭合）", "原厂 /gracia", "私有流（GPU 解压，高斯光栅化）", "Singer/Juggler/Doctor/Cycling/Fashion", "作品墙 Gracia 组（iframe）"],
            ].map((r) => (
              <tr key={r[0]} className="border-t border-white/5">
                {r.map((cell, i) => <td key={i} className="px-3 py-2 align-top">{cell}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2 className="mt-6 text-sm font-semibold text-mist-100">4DGS 案例 · 一键用自研引擎渲染</h2>
      <div className="mt-2 flex flex-wrap gap-2 text-xs">
        {[
          ["/wall", "12 个真实 4DGS（推荐）"],
          ["/engine/?model=cat", "猫 · 全片 50s"],
          ["/engine/?model=timtalk", "说话人 · 45.7s"],
          ["/engine/?model=wedding", "婚礼 · 8s"],
          ["/engine/?model=rocket", "火箭 · 34s 相机轨迹"],
          ["/engine/?model=wedding4d", "原生 4D · GPU compute"],
          ["/engine/?model=c4d", ".4dgs 容器 · 40 万点"],
          ["/engine/?model=proc", "程序化合成（对照）"],
        ].map(([href, label]) => (
          <a key={href} href={href} className="rounded-lg border border-primary/40 bg-primary/10 px-2.5 py-1.5 text-primary hover:bg-primary/20">{label}</a>
        ))}
      </div>

      <h2 className="mt-6 text-sm font-semibold text-mist-100">4DV 真实资产 · 原厂播放器同源借壳（本机镜像）</h2>
      <p className="mt-1 text-xs leading-relaxed text-mist-200">
        版权归 4DV.ai，仅本机技术研究；作品墙已用自研引擎分段流式渲染，这里保留原厂对照入口。
      </p>
      <div className="mt-2 flex flex-wrap gap-2 text-xs">
        {[
          ["/dv/viewer/wedding?nowheel&lang=en&showdemo=4dv", "婚礼 · 8s"],
          ["/dv/viewer/rocket?nowheel&lang=en&showdemo=4dv", "火箭 · 34s"],
          ["/dv/viewer/cat?nowheel&lang=en&showdemo=4dv", "猫 · 50s"],
          ["/dv/viewer/timtalk?nowheel&lang=en&showdemo=4dv", "说话人 · 45.7s"],
          ["/gracia/?domain=demo", "Gracia 原厂流"],
        ].map(([href, label]) => (
          <a key={href} href={href} className="rounded-lg border border-white/10 px-2.5 py-1.5 text-mist-200 hover:bg-white/5">{label}</a>
        ))}
      </div>

      <div className="mt-4 rounded-lg border-l-2 border-amber-400/60 bg-amber-400/5 p-3 text-xs leading-relaxed text-mist-200">
        诚实标注：① 主画布不渲染 GLB（RenderLoop 分层属独立大 PR）；② .ply 等静态高斯暂无内置真实采集案例，
        仅有 8 点微型样本；③ Gracia 为私有 mint v6/rigel v4 高斯编码，容器闭合无公开解码器，只能原厂 iframe；④ 所有链接本机 :5180 同源，断网可用。
        拖拽格式：<code className="rounded bg-white/5 px-1 py-0.5">.onnx .ply .spz .splat .sog .ksplat .4dgs</code>。
      </div>
    </div>
  );
}
