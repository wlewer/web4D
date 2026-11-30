import { useCallback, useEffect, useRef, useState } from "react";
import { Download, Hammer, Play, RefreshCw, Database, CircleAlert, Eye, EyeOff, RotateCcw } from "lucide-react";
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

/** 统一资产目录条目（与作品墙同源）：仅取展示开关所需字段。 */
type CatalogItem = {
  id: string; group: string; title: string; poster: string;
  renderer: string; available: boolean; wall_enabled: boolean;
};
type Visibility = { disabled: string[]; valid_total: number; shown: number; enabled?: boolean };

/** 与作品墙一致的中文显示名映射：catalog 保留英文 slug，界面只显示中文。 */
const NAME_ZH: Record<string, string> = {
  new_jazz: "新爵士", rocket: "火箭", wedding: "婚礼", cat: "猫",
  timtalk: "说话人", corgi: "柯基", dance_color: "彩色舞蹈", dance: "舞蹈",
  jazz: "爵士舞", "ysjf-sjg": "荧光舞", shiku_dtwd: "拾光舞台", timtalk_t1: "说话人·T1",
  mutant: "变异体", hellwarrior: "地狱战士", trex: "霸王龙", hook: "钩爪", standup: "站立",
  "avatar-0007_07": "神经虚拟人",
  Singer: "歌手", Juggler: "杂耍", Doctor: "医生", Cycling: "骑行", Fashion: "时装",
  "mint-ko": "格斗", "mint-wheel-of-wonder": "转盘", "mint-the-swing": "秋千",
  "mint-aim-high": "高跃", "mint-day-one-fans": "首批粉丝", "mint-il-pizzaiolo": "披萨师",
  "mint-make-a-wish": "许愿", "mint-awesome-velocity": "极速",
  "mint-checking-joints": "关节检查", "mint-shake-it-till-you-make-it": "尽情舞动",
};
const zhName = (id: string, name: string) => NAME_ZH[id] || NAME_ZH[name] || name;

const chip = "rounded px-1.5 py-0.5 text-[11px]";
const okChip = `${chip} bg-emerald-400/15 text-emerald-300`;
const offChip = `${chip} bg-white/5 text-mist-200/70`;

export default function Real4DGS() {
  const [items, setItems] = useState<RealCase[]>([]);
  const [err, setErr] = useState("");
  const [job, setJob] = useState<Job | null>(null);
  const timer = useRef<number | null>(null);
  // 作品墙展示控制：统一 catalog（非 three）+ 可见性状态；与下载转码 state 完全隔离。
  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  const [visibility, setVisibility] = useState<Visibility>({ disabled: [], valid_total: 0, shown: 0 });
  const [visErr, setVisErr] = useState("");
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    try {
      const { data } = await crudHttp.get<{ items: RealCase[] }>("/api/v1/real4dgs/cases");
      setItems(data.items);
      setErr("");
    } catch (e) {
      setErr(String(e));
    }
  }, []);

  const loadCatalog = useCallback(async () => {
    try {
      const [catRes, visRes] = await Promise.all([
        crudHttp.get<{ items: CatalogItem[] }>("/api/v1/asset-catalog"),
        crudHttp.get<Visibility>("/api/v1/asset-visibility"),
      ]);
      setCatalog(catRes.data.items.filter((x) => x.renderer !== "three"));
      setVisibility(visRes.data);
      setVisErr("");
    } catch (e) {
      setVisErr(String(e));
    }
  }, []);

  useEffect(() => {
    load();
    loadCatalog();
  }, [load, loadCatalog]);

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

  /** 切换单项显隐；后端返回最新全局状态，本地同步该条，避免再次全量拉取。 */
  const toggleVisible = async (item: CatalogItem) => {
    setBusy(item.id);
    try {
      const { data } = await crudHttp.post<Visibility>("/api/v1/asset-visibility", {
        id: item.id, enabled: !item.wall_enabled,
      });
      setVisibility(data);
      setCatalog((prev) => prev.map((x) => (x.id === item.id ? { ...x, wall_enabled: data.enabled ?? !item.wall_enabled } : x)));
      setVisErr("");
    } catch (e) {
      setVisErr(String(e));
    } finally {
      setBusy("");
    }
  };

  /** 一键恢复全部；逐项 POST 后重新拉取，保证与落盘配置一致。 */
  const showAll = async () => {
    setBusy("*");
    try {
      for (const item of catalog.filter((x) => !x.wall_enabled)) {
        await crudHttp.post("/api/v1/asset-visibility", { id: item.id, enabled: true });
      }
      await loadCatalog();
    } catch (e) {
      setVisErr(String(e));
    } finally {
      setBusy("");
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

      {/* 作品墙展示控制：统一 catalog 的显隐总控台，状态落盘 config/wall-visibility.json */}
      <section className="mt-6 rounded-xl border border-white/5 bg-white/[0.02] p-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0">
            <div className="text-sm font-medium text-mist-100">作品墙展示控制</div>
            <div className="text-[11px] text-mist-200/60">
              关闭的模型不在作品墙网格显示；状态持久保存，刷新后仍生效。
            </div>
          </div>
          <div className="ml-auto flex items-center gap-2">
            <span className="rounded bg-emerald-400/15 px-2 py-1 text-[11px] text-emerald-300">
              {visibility.shown}/{visibility.valid_total} 显示中
            </span>
            <button
              onClick={() => void showAll()}
              disabled={busy === "*" || visibility.disabled.length === 0}
              className="flex items-center gap-1 rounded bg-white/5 px-2 py-1 text-xs text-mist-200 transition-colors hover:bg-white/10 disabled:opacity-40"
              title="恢复全部模型在作品墙显示"
            >
              <RotateCcw size={12} /> 全部显示
            </button>
          </div>
        </div>

        {visErr && (
          <div className="mt-2 flex items-center gap-2 rounded bg-rose-400/10 px-2 py-1.5 text-[11px] text-rose-300">
            <CircleAlert size={12} /> {visErr}
          </div>
        )}

        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {catalog.map((item) => {
            const on = item.wall_enabled;
            return (
              <div
                key={item.id}
                className={`flex items-center gap-2 rounded-lg border p-2 transition-colors ${
                  on ? "border-white/10 bg-white/[0.03]" : "border-white/5 bg-black/30 opacity-60"
                }`}
              >
                <span className="relative block h-9 w-12 shrink-0 overflow-hidden rounded bg-black">
                  {item.poster ? (
                    <img src={item.poster} alt="" loading="lazy" className="h-full w-full object-cover" />
                  ) : null}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs text-mist-100" title={item.title}>
                    {zhName(item.id, item.title)}
                  </span>
                  <span className="block truncate text-[10px] text-mist-200/50" title={item.group}>
                    {item.group}
                  </span>
                </span>
                <button
                  onClick={() => void toggleVisible(item)}
                  disabled={busy === item.id}
                  className={`flex shrink-0 items-center gap-1 rounded px-2 py-1 text-[11px] transition-colors disabled:opacity-40 ${
                    on
                      ? "bg-emerald-400/15 text-emerald-300 hover:bg-emerald-400/25"
                      : "bg-white/5 text-mist-200 hover:bg-white/10"
                  }`}
                  title={on ? "关闭后在作品墙网格隐藏该模型" : "开启后在作品墙网格显示该模型"}
                  aria-label={`${on ? "隐藏" : "显示"} ${zhName(item.id, item.title)}`}
                >
                  {on ? <Eye size={12} /> : <EyeOff size={12} />}
                  {on ? "显示中" : "已隐藏"}
                </button>
              </div>
            );
          })}
        </div>
        {catalog.length === 0 && (
          <div className="mt-3 text-[11px] text-mist-200/50">加载资产清单…</div>
        )}
      </section>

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
