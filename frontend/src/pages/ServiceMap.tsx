import { useEffect, useState } from "react";
import {
  Check, Copy, ExternalLink, Layers, Server, ShieldCheck,
} from "lucide-react";

/**
 * 「入口与服务」：把端口收敛后的架构讲清楚，并给出可操作的在线状态。
 * 所有探测都打 5180 的同源路径 —— 绝不主动访问 3001/3002/3003/8000，
 * 否则就违背「浏览器只访问一个端口」这条硬约束。
 */
const ENTRY = "http://127.0.0.1:5180";

type Mount = {
  path: string;
  label: string;
  desc: string;
  probe: string;
  internal: string;
  open?: string;
};

const MOUNTS: Mount[] = [
  {
    path: "/", label: "控制台", desc: "总览 / 采集棚 / 管线看板 / 4D 播放器 / 技术台账",
    probe: "/", internal: "frontend/src", open: "/",
  },
  {
    path: "/engine", label: "自研 4DGS 引擎", desc: "WebGPU + WGSL + ONNX，真实 4DGS 原生渲染",
    probe: "/engine/", internal: "4dgs-viewer（进程内子 Vite）", open: "/engine/?model=hq",
  },
  {
    path: "/engine/assets-lab.html", label: "合规资产实验室", desc: "15 个 GLB 海报网格 / 动画 / 署名 / 引擎与标准",
    probe: "/engine/assets-lab.html", internal: "4dgs-viewer/public/models/compliant", open: "/engine/assets-lab.html",
  },
  {
    path: "/dv", label: "4DV 原厂镜像", desc: "火箭 / 婚礼真采集资产，iframe 借壳兜底",
    probe: "/dv/viewer/sw.js", internal: "4dv-local（静态托管）", open: "/dv/viewer/wedding?nowheel&lang=en&showdemo=4dv&autostart=1",
  },
  {
    path: "/gracia", label: "Gracia 原厂镜像", desc: "神经体渲染体积视频（非高斯），格式对照",
    probe: "/gracia/api/sources", internal: "gracia-local（静态托管）", open: "/gracia/",
  },
  {
    path: "/api、/outputs", label: "后台 API", desc: "模块台账 / 项目 / 任务 / 生成产物",
    probe: "/api/v1/modules", internal: "FastAPI :8001（仅内部）",
  },
];

type Status = "checking" | "up" | "down";

export default function ServiceMap() {
  const [tab, setTab] = useState<"map" | "ports">("map");
  const [status, setStatus] = useState<Record<string, Status>>({});
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setStatus(Object.fromEntries(MOUNTS.map((m) => [m.path, "checking"])));
    void Promise.all(
      MOUNTS.map(async (m) => {
        let ok = false;
        try {
          const r = await fetch(m.probe, { cache: "no-store" });
          ok = r.ok;
        } catch { ok = false; }
        return [m.path, ok ? "up" : "down"] as const;
      })
    ).then((pairs) => {
      if (!cancelled) setStatus(Object.fromEntries(pairs) as Record<string, Status>);
    });
    return () => { cancelled = true; };
  }, []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(ENTRY);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch { /* 非安全上下文忽略 */ }
  };

  const upCount = Object.values(status).filter((s) => s === "up").length;

  return (
    <div className="space-y-5">
      {/* 页签：按「先看能点什么 → 再看为什么只有两个端口」的操作顺序 */}
      <div className="flex items-center gap-2 border-b border-white/10 pb-3">
        <button
          onClick={() => setTab("map")}
          className={`rounded-xl px-3.5 py-2 text-xs transition ${tab === "map"
            ? "bg-primary/15 text-primary" : "text-mist-200 hover:bg-white/5"}`}
        >
          ① 入口地图 · 能点什么
        </button>
        <button
          onClick={() => setTab("ports")}
          className={`rounded-xl px-3.5 py-2 text-xs transition ${tab === "ports"
            ? "bg-primary/15 text-primary" : "text-mist-200 hover:bg-white/5"}`}
        >
          ② 端口与冲突 · 为什么只有两个
        </button>
        <span className="ml-auto text-xs text-mist-200">
          同源在线 <b className={upCount === MOUNTS.length ? "text-emerald-400" : "text-amber-400"}>
            {upCount}/{MOUNTS.length}
          </b>
        </span>
      </div>

      {tab === "map" ? (
        <>
          <section className="glass p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-xs text-mist-200">web4D 唯一对外入口</div>
                <div className="mt-1 font-mono text-xl text-primary">{ENTRY}</div>
                <div className="mt-1 text-xs leading-relaxed text-mist-200">
                  控制台、自研引擎、4DV / Gracia 原厂镜像、资产实验室、后台 API 都从这里进；
                  浏览器与文档都不再出现其它端口。
                </div>
              </div>
              <button
                onClick={copy}
                className="flex items-center gap-1.5 rounded-xl border border-primary/40 bg-primary/10 px-3 py-2 text-xs text-primary transition hover:bg-primary/20"
              >
                {copied ? <Check size={13} /> : <Copy size={13} />}
                {copied ? "已复制" : "复制地址"}
              </button>
            </div>
          </section>

          <section className="glass p-5" aria-label="同源挂载表">
            <div className="flex items-center gap-2 text-base font-medium">
              <Layers size={16} /> 同源挂载与在线状态
            </div>
            <div className="mt-1 text-xs text-mist-200">
              状态探测全部走 5180 同源路径，不主动访问任何内部端口。
            </div>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[720px] text-left text-xs">
                <thead className="text-mist-200">
                  <tr className="border-b border-white/10">
                    <th className="py-2 pr-3 font-normal">状态</th>
                    <th className="py-2 pr-3 font-normal">路径</th>
                    <th className="py-2 pr-3 font-normal">能力</th>
                    <th className="py-2 pr-3 font-normal">内部来源</th>
                    <th className="py-2 font-normal">打开</th>
                  </tr>
                </thead>
                <tbody>
                  {MOUNTS.map((m) => {
                    const s = status[m.path] ?? "checking";
                    return (
                      <tr key={m.path} className="border-b border-white/5 last:border-0">
                        <td className="py-2.5 pr-3">
                          <span className={s === "up" ? "text-emerald-400"
                            : s === "down" ? "text-rose-400" : "text-mist-200"}>
                            {s === "up" ? "● 在线" : s === "down" ? "● 离线" : "○ 检测中"}
                          </span>
                        </td>
                        <td className="py-2.5 pr-3 font-mono text-primary">{m.path}</td>
                        <td className="py-2.5 pr-3">
                          <div>{m.label}</div>
                          <div className="mt-0.5 text-mist-200">{m.desc}</div>
                        </td>
                        <td className="py-2.5 pr-3 font-mono text-mist-200">{m.internal}</td>
                        <td className="py-2.5">
                          {m.open && (
                            <a href={m.open} target="_blank" rel="noreferrer"
                              className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-mist-100 transition hover:bg-white/10">
                              打开 <ExternalLink size={11} />
                            </a>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : (
        <>
          <section className="glass p-5" aria-label="端口台账">
            <div className="flex items-center gap-2 text-base font-medium">
              <Server size={16} /> web4D 端口台账（仅 2 个监听）
            </div>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-emerald-400/30 bg-emerald-400/5 p-4">
                <div className="font-mono text-lg text-emerald-400">:5180</div>
                <div className="mt-1 text-xs font-medium">唯一对外 · 控制台</div>
                <div className="mt-2 text-xs leading-relaxed text-mist-200">
                  Vite 单进程。/engine 由进程内子 Vite 实时编译，/dv 与 /gracia 由中间件直读本地目录，
                  /api、/outputs 反代到后端。用户只访问这一个地址。
                </div>
              </div>
              <div className="rounded-xl border border-primary/30 bg-primary/5 p-4">
                <div className="font-mono text-lg text-primary">:8001</div>
                <div className="mt-1 text-xs font-medium">仅内部 · FastAPI</div>
                <div className="mt-2 text-xs leading-relaxed text-mist-200">
                  浏览器不直接访问。所有请求经 :5180 的 /api 代理转发；
                  断网部署时它也只是本机回环，不依赖任何外站。
                </div>
              </div>
            </div>
          </section>

          <section className="glass p-5" aria-label="端口红线">
            <div className="flex items-center gap-2 text-base font-medium">
              <ShieldCheck size={16} /> 与其它项目的冲突红线
            </div>
            <div className="mt-3 space-y-2 text-xs leading-relaxed">
              <div className="rounded-xl border border-rose-400/25 bg-rose-400/5 p-3">
                <b className="text-rose-300">:3001 已被 web3D 的 node src/index.js 占用</b>
                <div className="mt-1 text-mist-200">
                  旧栈硬要用 :3001 起自研引擎，加 --strictPort 后必然启动失败 —— 这正是「开发受阻」的根因。
                  新方案彻底不再监听 3001，也不要求 web3D 改端口或让进程。
                </div>
              </div>
              <div className="rounded-xl border border-white/10 bg-white/5 p-3">
                <b>绝不碰 web3D 的 :8000 / :5173</b>
                <div className="mt-1 text-mist-200">
                  frontend/vite.config.ts 的默认端口已从 5173 改为 5180，代理默认从 8000 改为 8001；
                  手动执行 npm run dev 也不会串库。
                </div>
              </div>
              <div className="rounded-xl border border-white/10 bg-white/5 p-3">
                <b>已移除的冗余端口</b>
                <div className="mt-1 text-mist-200">
                  :3002（4DV）、:3003（Gracia）、:5174（旧 --web4d 前端）不再启动；
                  原 serve.cjs 仍保留在仓库里作独立兜底，但默认不监听。
                </div>
              </div>
            </div>
            <div className="mt-4 rounded-xl border border-white/10 bg-black/25 p-3 font-mono text-xs text-mist-100">
              <div className="text-mist-200"># 一键启动（只起 5180 + 8001）</div>
              <div className="mt-1">start-4dgs.bat</div>
              <div className="mt-2 text-mist-200"># 端口自检（不启停服务）</div>
              <div className="mt-1">node tools/dev-server.mjs --dry-run</div>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
