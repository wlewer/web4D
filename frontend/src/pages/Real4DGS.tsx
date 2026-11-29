import { useCallback, useEffect, useRef, useState } from "react";
import { Download, Hammer, Play, RefreshCw, Database, CircleAlert } from "lucide-react";
import { crudHttp } from "@/api/crud";
import PageHeader from "@/components/PageHeader";

interface CaseMeta {
  N?: number;
  duration?: number;
  file_mb?: number;
  sh?: { deg: number; coeffs: number; nonzero_pct: number; absmean: number };
  built_at?: string;
}

interface RealCase {
  case: string;
  slug: string;
  has_source: boolean;
  high_kind: "ply" | "container" | "none";
  segments: number;
  source_file: string | null;
  source_ply: string | null;
  source_mb: number;
  onnx: string | null;
  onnx_mb: number;
  meta: CaseMeta | null;
  duration: number;
  official_url: string;
  play_url: string | null;
  poster: string;
}

interface Job {
  id: string;
  kind: string;
  case: string;
  status: "running" | "done" | "error";
  elapsed: number;
  log: string[];
  case_info: RealCase | null;
}

const chip = "rounded px-1.5 py-0.5 text-[11px]";
const okChip = `${chip} bg-emerald-400/15 text-emerald-300`;
const offChip = `${chip} bg-white/5 text-mist-200/70`;

export default function Real4DGS() {
  const [items, setItems] = useState<RealCase[]>([]);
  const [err, setErr] = useState("");
  const [job, setJob] = useState<Job | null>(null);
  const timer = useRef<number | null>(null);

  const load = useCallback(async () => {
    try {
      const { data } = await crudHttp.get<{ items: RealCase[] }>("/api/v1/real4dgs/cases");
      setItems(data.items);
      setErr("");
    } catch (e) {
      setErr(String(e));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => () => {
    if (timer.current) window.clearInterval(timer.current);
  }, []);

  const poll = (id: string) => {
    if (timer.current) window.clearInterval(timer.current);
    timer.current = window.setInterval(async () => {
      try {
        const { data } = await crudHttp.get<Job>(`/api/v1/real4dgs/jobs/${id}`);
        setJob(data);
        if (data.status !== "running") {
          if (timer.current) window.clearInterval(timer.current);
          timer.current = null;
          load();
        }
      } catch {
        /* job 可能因后端重启丢失 */
      }
    }, 2000);
  };

  const startJob = async (path: "fetch" | "build", c: RealCase) => {
    try {
      const { data } = await crudHttp.post<{ job: string }>(`/api/v1/real4dgs/${path}`, { case: c.case });
      setJob({ id: data.job, kind: path, case: c.case, status: "running", elapsed: 0, log: [], case_info: null });
      poll(data.job);
    } catch (e) {
      setErr(String(e));
    }
  };

  const ready = items.filter((i) => i.onnx).length;

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title="真实 4DGS 资产库"
        description={
          <>
            官方 4DV 案例清单 → 本机补下高清档 → 解码 element sh（deg2）→ 转码引擎 ONNX（80 万点 + 密度补偿）→
            引擎动态 <code className="mx-1 rounded bg-white/5 px-1.5 py-0.5 text-xs">?asset=</code> 直接播放。
            当前可渲染 <b className="text-emerald-300">{ready}</b> / {items.length} 个案例。
          </>
        }
      />

      {err && (
        <div className="mt-3 flex items-center gap-2 rounded-lg bg-rose-400/10 px-3 py-2 text-xs text-rose-300">
          <CircleAlert size={14} /> {err}
        </div>
      )}

      <div className="mt-5 overflow-hidden rounded-xl border border-white/5">
        <table className="w-full text-left text-xs">
          <thead className="bg-white/5 text-[11px] uppercase tracking-wide text-mist-200/70">
            <tr>
              <th className="px-3 py-2">案例</th>
              <th className="px-3 py-2">源数据</th>
              <th className="px-3 py-2">引擎资产</th>
              <th className="px-3 py-2">时长</th>
              <th className="px-3 py-2">球谐</th>
              <th className="px-3 py-2 text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            {items.map((c) => (
              <tr key={c.case} className="border-t border-white/5 hover:bg-white/[0.03]">
                <td className="px-3 py-2">
                  <div className="font-medium">{c.case}</div>
                  <div className="text-[10px] text-mist-200/50">{c.onnx ?? c.source_ply ?? "未下载"}</div>
                </td>
                <td className="px-3 py-2">
                  {c.has_source ? (
                    <span className={okChip} title={c.source_file || ""}>
                      {c.source_mb} MB{c.segments > 1 ? ` · 首段 1/${c.segments}` : ""}
                    </span>
                  ) : c.high_kind === "container" ? (
                    <span className={`${chip} bg-amber-400/15 text-amber-300`} title=".4dv 实测为单个压缩 PLY（magic=ply），下载后可走同一转码链">
                      4DV 容器（PLY 内核）
                    </span>
                  ) : c.high_kind === "ply" ? (
                    <span className={offChip}>缺高清档</span>
                  ) : (
                    <span className={offChip}>无高清源</span>
                  )}
                </td>
                <td className="px-3 py-2">
                  {c.onnx ? (
                    <span className={okChip}>
                      {c.meta?.N ?? "?"} 点 · {c.meta?.sh ? `SH deg${c.meta.sh.deg}` : "SH ?"}
                    </span>
                  ) : (
                    <span className={offChip}>未转码</span>
                  )}
                </td>
                <td className="px-3 py-2 text-mist-200/80">{c.duration ? `${Number(c.duration).toFixed(1)}s` : "—"}</td>
                <td className="px-3 py-2 text-mist-200/80">
                  {c.meta?.sh ? `${c.meta.sh.coeffs} 系数 · 非零 ${c.meta.sh.nonzero_pct}%` : "—"}
                </td>
                <td className="px-3 py-2">
                  <div className="flex items-center justify-end gap-1.5">
                    {!c.has_source && (
                      <button
                        onClick={() => startJob("fetch", c)}
                        className="flex items-center gap-1 rounded bg-sky-400/15 px-2 py-1 text-sky-300 hover:bg-sky-400/25"
                        title="从 4DV 官方公开 demo 补下高清档（Range 续传，断点可重跑）"
                      >
                        <Download size={12} /> 下载
                      </button>
                    )}
                    {c.has_source && (
                      <button
                        onClick={() => startJob("build", c)}
                        className="flex items-center gap-1 rounded bg-amber-400/15 px-2 py-1 text-amber-300 hover:bg-amber-400/25"
                        title="解码 + SH 转码 + 生成引擎 ONNX（约 1–3 分钟）"
                      >
                        <Hammer size={12} /> 转码
                      </button>
                    )}
                    {c.play_url && (
                      <a
                        href={
                          c.meta
                            ? `${c.play_url}&count=${encodeURIComponent(`${c.meta.N?.toLocaleString?.() ?? c.meta.N} 点 · deg${c.meta.sh?.deg ?? '?'} SH · 资产库转码`)}&sh=${encodeURIComponent(`deg${c.meta.sh?.deg ?? '?'} · ${c.meta.sh?.coeffs ?? '?'} 系数 · 非零 ${c.meta.sh?.nonzero_pct ?? '?'}%`)}`
                            : c.play_url
                        }
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-1 rounded bg-emerald-400/15 px-2 py-1 text-emerald-300 hover:bg-emerald-400/25"
                      >
                        <Play size={12} /> 播放
                      </a>
                    )}
                    <a
                      href={c.official_url}
                      target="_blank"
                      rel="noreferrer"
                      className="rounded bg-white/5 px-2 py-1 text-mist-200 hover:bg-white/10"
                      title="需要联网：4DV 官方播放器"
                    >
                      官方
                    </a>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {job && (
        <div className="mt-5 rounded-xl border border-white/5 bg-black/30 p-3">
          <div className="flex items-center justify-between text-xs">
            <div className="flex items-center gap-2">
              <Database size={14} className="text-sky-300" />
              <b>{job.case}</b>
              <span className="text-mist-200/60">{job.kind === "fetch" ? "下载高清档" : "解码 + 转码"}</span>
              <span className={job.status === "done" ? okChip : job.status === "error" ? `${chip} bg-rose-400/15 text-rose-300` : `${chip} bg-amber-400/15 text-amber-300`}>
                {job.status} · {job.elapsed}s
              </span>
            </div>
            <button onClick={() => load()} className="flex items-center gap-1 rounded bg-white/5 px-2 py-1 text-mist-200 hover:bg-white/10">
              <RefreshCw size={12} /> 刷新
            </button>
          </div>
          <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all text-[11px] leading-5 text-mist-200/80">
            {job.log.slice(-40).join("\n") || "等待输出…"}
          </pre>
        </div>
      )}

      <div className="mt-6 rounded-xl border border-white/5 bg-white/[0.02] p-4 text-xs text-mist-200/80">
        <div className="mb-2 font-medium text-mist-100">来源与开源社区（与后端技术台账同源）</div>
        <ul className="space-y-1">
          <li>4DV.ai 官方播放器：<a className="text-sky-300 underline" href="https://www.4dv.ai" target="_blank" rel="noreferrer">www.4dv.ai</a>（案例源为公开 demo，仅本机技术研究，不再分发）</li>
          <li>渲染主线 Visionary（Apache-2.0）：<a className="text-sky-300 underline" href="https://github.com/Visionary-Laboratory/visionary" target="_blank" rel="noreferrer">Visionary-Laboratory/visionary</a></li>
          <li>训练参考 4DGaussians（Apache-2.0）：<a className="text-sky-300 underline" href="https://github.com/hustvl/4DGaussians" target="_blank" rel="noreferrer">hustvl/4DGaussians</a>；FreeTimeGS（AGPL-3.0，只读语义）</li>
          <li>静态高斯渲染参考 Spark（MIT）：<a className="text-sky-300 underline" href="https://github.com/sparkjsdev/spark" target="_blank" rel="noreferrer">sparkjsdev/spark</a></li>
        </ul>
      </div>
    </div>
  );
}
