import { ArrowLeft } from "lucide-react";
import { Link } from "react-router-dom";

/**
 * 资料 · 引擎与标准（原资产实验室 ② 页签）。
 * 内容为技术结论，不应随实验室页签迁移而丢失；数据来源：/api/v1/modules 与 docs/。
 */
export default function DocEngine() {
  return (
    <div className="mx-auto max-w-6xl">
      <div className="flex flex-wrap items-center gap-2">
        <Link to="/wall" className="flex items-center gap-1 rounded-lg border border-white/10 px-2.5 py-1.5 text-xs text-mist-200 hover:bg-white/5">
          <ArrowLeft size={13} /> 作品墙
        </Link>
        <h1 className="text-2xl font-semibold neon-text">引擎与标准 · 我们到底用哪个</h1>
      </div>
      <p className="mt-2 text-sm leading-relaxed text-mist-200">
        三条渲染链路各司其职：主画布是 4DGS（自研 WebGPU），网格 GLB 在资产实验室（Three.js），
        原厂私有流（4DV / Gracia）只做 iframe 兜底。下面同时给出「哪一层最符合行业规范」与升级红线。
        同一份结论已写入后台 <code className="rounded bg-white/5 px-1.5 py-0.5 text-xs">/api/v1/modules</code>，
        可在「技术台账」逐模块查看版本修复痕迹。
      </p>

      <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
        {[
          {
            title: "主 4DGS 画布",
            tag: "主线 · 自研",
            items: [
              "引擎：自研 WebGPU + WGSL，底子 Visionary（Apache-2.0）。",
              "契约：ONNX gaussian_f16[N,10] + color_sh[N,48] + num_points；native4d 静态基准 + motion.bin（pos0 + motion + μT/σT）。",
              "时间维：?seq= 分段流式（本段 5s 窗口 + 预取/回收），seek 只写 uniform。",
              "真资产：12 个 4DV 案例（cat 50s / timtalk 45.7s / dance_color 73s 等）+ 6 个 Visionary ONNX。",
            ],
          },
          {
            title: "iframe 借壳兜底",
            tag: "稳定兜底",
            items: [
              "4DV 原厂播放器（/dv）与 Gracia 原厂播放器（/gracia）本机镜像。",
              "全部离线同源，不请求外站；Gracia 为 mint v6/rigel v4 私有 4DGS 编码——取证确认含高斯光栅化（SplatsVS/FS），但容器闭合、无公开解码器，界面已诚实标注。",
              "战略：借壳不动，主线逐步替换为自研引擎。",
            ],
          },
          {
            title: "网格资产实验室",
            tag: "测试专用",
            items: [
              "Three.js WebGLRenderer + GLTFLoader + AnimationMixer + OrbitControls。",
              "15 个本地合规 GLB 的离线调用、扩展解析、动画时钟与海报拍摄。",
              "为何不进主画布：RenderLoop 只接受 pointCloud 喂 splatting pass，合流需分层重构（独立大 PR）。",
            ],
          },
          {
            title: "宿主前端",
            tag: "编排层",
            items: [
              "React + Vite；唯一入口 :5180（/engine /dv /gracia 同源挂载），内部 API :8001。",
              "技术台账由后台 ModuleRegistry 驱动，跨会话保留开发痕迹。",
            ],
          },
        ].map((c) => (
          <section key={c.title} className="rounded-xl border border-white/5 bg-white/[0.03] p-4">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-mist-100">{c.title}</h2>
              <span className="rounded border border-primary/40 px-1.5 py-0.5 text-[10px] text-primary">{c.tag}</span>
            </div>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-xs leading-relaxed text-mist-200">
              {c.items.map((t) => <li key={t}>{t}</li>)}
            </ul>
          </section>
        ))}
      </div>

      <h2 className="mt-6 text-sm font-semibold text-mist-100">行业规范标准符合度（哪一层最“标准”）</h2>
      <div className="mt-2 overflow-x-auto rounded-xl border border-white/5">
        <table className="w-full text-left text-xs">
          <thead className="bg-white/5 text-mist-200">
            <tr>{["层面", "当前采用", "行业规范 / 标准", "结论"].map((h) => <th key={h} className="whitespace-nowrap px-3 py-2 font-medium">{h}</th>)}</tr>
          </thead>
          <tbody className="text-mist-200">
            {[
              ["网格资产容器", "GLB（glTF 2.0 二进制）", "Khronos glTF 2.0", "✅ 唯一有正式规范背书的一层"],
              ["材质 / 几何扩展", "KHR_materials_sheen / texture_transform / clearcoat / transmission、EXT_mesh_gpu_instancing", "Khronos KHR_* / EXT_*", "✅ 按 required/used 解析，可降级"],
              ["动画", "glTF animations + AnimationMixer", "glTF LINEAR / STEP / CUBICSPLINE", "✅ 三种插值都有本地样本"],
              ["贴图", "GLB 内嵌 JPEG/PNG", "glTF images / bufferView", "✅ 自包含、断网可用"],
              ["许可合规", "SPDX 白名单 CC0-1.0 / CC-BY-4.0 + ATTRIBUTION", "SPDX License List", "✅ NC/LicenseRef 拒绝"],
              ["渲染 API", "主画布 WebGPU / 实验室 WebGL2", "W3C WebGPU 1.0、WebGL 2.0", "✅ 标准 Web API"],
              ["4DGS 资产", "自研 ONNX + motion.bin 分段流式；PLY/SPLAT/SPZ/SOG", "尚无官方标准格式", "⚠️ 事实标准，升级必须跑 verify/ 全套"],
            ].map((r) => (
              <tr key={r[0]} className="border-t border-white/5">
                {r.map((cell, i) => <td key={i} className="px-3 py-2 align-top">{cell}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-3 rounded-lg border-l-2 border-emerald-400/60 bg-emerald-400/5 p-3 text-xs leading-relaxed text-mist-200">
        结论：网格侧 glTF 2.0 / Khronos 全链路是唯一有正式标准背书的一层；4DGS 侧没有统一标准，
        我们以 Visionary ONNX + FreeTimeGS 语义（μT/σT）作事实标准，不能把自研契约当成行业标准。
        升级顺序：先动加载器 / 契约层，不动渲染核心，每步跑 verify/ 全套判据与阴性对照，并保留 iframe 兜底。
      </div>

      <h2 className="mt-6 text-sm font-semibold text-mist-100">开源技术升级路径与许可红线</h2>
      <div className="mt-2 overflow-x-auto rounded-xl border border-white/5">
        <table className="w-full text-left text-xs">
          <thead className="bg-white/5 text-mist-200">
            <tr>{["组件", "许可", "能否商用 / 改造", "更新策略"].map((h) => <th key={h} className="whitespace-nowrap px-3 py-2 font-medium">{h}</th>)}</tr>
          </thead>
          <tbody className="text-mist-200">
            {[
              ["Visionary（引擎底子）", "Apache-2.0", "✅ 可改可发", "升级前跑 ONNX 契约判据 + 双资产预览"],
              ["Spark（WebGL 3DGS）", "MIT", "✅ 可改可发", "WebGPU 不可用时的降级路线"],
              ["4DGaussians（CVPR'24）", "Apache-2.0", "✅ 可改可发", "训练基准对照，不进渲染主链路"],
              ["FreeTimeGS（4DV 血统）", "AGPL-3.0", "⚠️ 传染性", "只作训练路线参考，不并入产品代码"],
              ["4DGT（Meta）", "CC BY-NC", "❌ 禁商用", "只读参考"],
              ["4DV / Gracia 原厂", "闭源", "❌ 仅本机验证", "iframe 借壳，不复制其代码"],
              ["three.js（实验室）", "MIT", "✅ 可改可发", "升级回归 15 个 GLB 加载 + 重拍海报"],
            ].map((r) => (
              <tr key={r[0]} className="border-t border-white/5">
                {r.map((cell, i) => <td key={i} className="px-3 py-2 align-top">{cell}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-3 text-[11px] text-mist-200/60">
        台账同步：结论由 tools/seed_mesh_registry.py 写入 ModuleRegistry；海报本机渲染实拍（480×360），禁止外链图片。
      </div>
    </div>
  );
}
