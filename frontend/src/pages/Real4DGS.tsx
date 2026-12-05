import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CircleAlert, Database, Download, ExternalLink, Eye, EyeOff, Hammer,
  LayoutGrid, List, Play, RefreshCw, RotateCcw, Search,
} from "lucide-react";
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

/** 统一资产目录条目（与作品墙同源）：展示所需字段 + 4DV 转码状态字段。 */
type CatalogItem = {
  id: string; group: string; kind: string; renderer: string;
  title: string; poster: string; url: string;
  duration: number; points: string; point_count: number | null;
  sh: { deg?: number; coeffs?: number; nonzero_pct?: number; absmean?: number } | null;
  segments: number; available: boolean; wall_enabled: boolean;
  audio?: string; has_audio?: boolean; source?: string; license?: string;
  sequence?: string | null; total_seconds?: number; sequence_error?: string | null;
  /** 用户提交时间（ISO）；用于网格“最新在前”排序，内置资产为空。 */
  created_at?: string;
  mode?: string;
  preview?: string | null;
};
type Visibility = { disabled: string[]; valid_total: number; shown: number; enabled?: boolean };

/** 卡片墙 / 技术清单共用同一行数据；caseInfo 仅 4DV 案例有，保留下载/转码入口。 */
type UnifiedAsset = CatalogItem & {
  name: string;
  caseInfo: RealCase | null;
  synthetic?: boolean;
  sourceLabel: string;
  durationLabel: string;
  shLabel: string;
  playUrl: string;
};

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

const GROUP_SHORT: Record<string, string> = {
  "4DV 官方采集": "4DV 采集",
  "Visionary 官方": "Visionary",
  "Visionary 官方 · 骨骼高斯": "骨骼高斯",
  "Gracia 官方流（原厂渲染 · 非高斯）": "Gracia 流",
  "Gracia 商店作品（原厂渲染 · 可操控）": "Gracia 商店",
};
const groupShort = (g: string) => GROUP_SHORT[g] ?? g.split("（")[0];

const chip = "rounded px-1.5 py-0.5 text-[11px]";
const okChip = `${chip} bg-emerald-400/15 text-emerald-300`;
const offChip = `${chip} bg-white/5 text-mist-200/70`;

/** 播放链接带上资产库转码元信息，引擎 banner 能看到点数 / SH 来源。 */
function playUrlWithMeta(url: string, meta: CaseMeta | null | undefined): string {
  if (!url || !meta) return url;
  const count = `${meta.N?.toLocaleString?.() ?? meta.N ?? "?"} 点 · deg${meta.sh?.deg ?? "?"} SH · 资产库转码`;
  const sh = `deg${meta.sh?.deg ?? "?"} · ${meta.sh?.coeffs ?? "?"} 系数 · 非零 ${meta.sh?.nonzero_pct ?? "?"}%`;
  return `${url}${url.includes("?") ? "&" : "?"}count=${encodeURIComponent(count)}&sh=${encodeURIComponent(sh)}`;
}

/** catalog 已可播资产 + 同一条 4DV 转码台账，合成一行统一数据。 */
function decorate(x: CatalogItem, caseInfo: RealCase | null, synthetic = false): UnifiedAsset {
  const durationLabel = Number(x.duration) > 0 ? `${Number(x.duration).toFixed(1)}s` : "—";
  const shLabel = x.sh?.deg ? `deg${x.sh.deg} · ${x.sh.coeffs ?? "?"} 系数` : "—";
  let sourceLabel = "—";
  if (caseInfo) {
    sourceLabel = caseInfo.has_source
      ? `${caseInfo.source_mb} MB${caseInfo.segments > 1 ? ` · ${caseInfo.segments} 段` : ""}`
      : caseInfo.high_kind === "container" ? "4DV 容器（PLY 核）" : "缺高清档";
  } else if (x.group.startsWith("Gracia 商店")) {
    sourceLabel = "商店整包";
  } else if (x.group.startsWith("Gracia")) {
    sourceLabel = "原厂流";
  } else if (x.group.startsWith("Visionary")) {
    sourceLabel = "Visionary 官方";
  }
  return {
    ...x,
    name: zhName(x.id, x.title),
    caseInfo,
    synthetic,
    sourceLabel,
    durationLabel,
    shLabel,
    playUrl: playUrlWithMeta(x.url, caseInfo?.meta),
  };
}

/** catalog 默认只列已转码资产；未转码的 4DV 案例补成只读行，下载/转码入口不丢。 */
function syntheticFromCase(c: RealCase): CatalogItem {
  return {
    id: `dv-${c.slug}`, group: "4DV 官方采集", kind: "4dgs", renderer: "engine",
    title: c.case, poster: c.poster || "", url: c.play_url || "",
    duration: c.duration, points: c.onnx ? "—" : "未转码", point_count: c.meta?.N ?? null,
    sh: c.meta?.sh ?? null, segments: c.segments, available: Boolean(c.onnx),
    wall_enabled: false, source: c.source_ply ?? "", license: "4DV 官方公开 demo · 仅本机技术研究",
  };
}

export default function Real4DGS() {
  const [items, setItems] = useState<RealCase[]>([]);
  const [err, setErr] = useState("");
  const [job, setJob] = useState<Job | null>(null);
  const timer = useRef<number | null>(null);
  // 统一目录：卡片墙与技术清单共用；显隐状态与作品墙同源，落盘 config/wall-visibility.json。
  const [catalog, setCatalog] = useState<UnifiedAsset[]>([]);
  const [visibility, setVisibility] = useState<Visibility>({ disabled: [], valid_total: 0, shown: 0 });
  const [visErr, setVisErr] = useState("");
  const [busy, setBusy] = useState("");
  const [view, setView] = useState<"cards" | "table">("cards");
  const [group, setGroup] = useState("all");
  const [q, setQ] = useState("");

  /** 一次拉取三份数据，按 dv-<slug> 把 catalog 与 4DV 转码台账对齐。 */
  const load = useCallback(async () => {
    try {
      const [catRes, visRes, caseRes] = await Promise.all([
        crudHttp.get<{ items: CatalogItem[] }>("/api/v1/asset-catalog"),
        crudHttp.get<Visibility>("/api/v1/asset-visibility"),
        crudHttp.get<{ items: RealCase[] }>("/api/v1/real4dgs/cases"),
      ]);
      const cases = caseRes.data.items;
      const caseMap = new Map(cases.map((c) => [`dv-${c.slug}`, c]));
      const merged: UnifiedAsset[] = catRes.data.items
        .filter((x) => x.renderer !== "three")
        .map((x) => decorate(x, caseMap.get(x.id) ?? null));
      const known = new Set(merged.map((x) => x.id));
      for (const c of cases) {
        const id = `dv-${c.slug}`;
        if (!known.has(id)) merged.push(decorate(syntheticFromCase(c), c, true));
      }
      // 网格降序：用户提交按 created_at 最新在前；内置资产无时间，保持原顺序跟在后面。
      const ts = (x: CatalogItem) => Date.parse(x.created_at || "") || 0;
      merged.sort((a, b) => ts(b) - ts(a));
      setItems(cases);
      setCatalog(merged);
      setVisibility(visRes.data);
      setErr("");
      setVisErr("");
    } catch (e) {
      const msg = String(e);
      setErr(msg);
      setVisErr(msg);
    }
  }, []);

  useEffect(() => {
    void load();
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
          void load();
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
  const toggleVisible = async (item: UnifiedAsset) => {
    setBusy(item.id);
    try {
      const { data } = await crudHttp.post<Visibility>("/api/v1/asset-visibility", {
        id: item.id, enabled: !item.wall_enabled,
      });
      setVisibility(data);
      setCatalog((prev) => prev.map((x) =>
        x.id === item.id ? { ...x, wall_enabled: data.enabled ?? !item.wall_enabled } : x
      ));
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
      for (const item of catalog.filter((x) => !x.wall_enabled && !x.synthetic)) {
        await crudHttp.post("/api/v1/asset-visibility", { id: item.id, enabled: true });
      }
      await load();
    } catch (e) {
      setVisErr(String(e));
    } finally {
      setBusy("");
    }
  };

  const groups = useMemo(() => Array.from(new Set(catalog.map((x) => x.group))), [catalog]);
  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    return catalog.filter((x) =>
      (group === "all" || x.group === group) &&
      (!s || `${x.name} ${x.title} ${x.id} ${x.group}`.toLowerCase().includes(s))
    );
  }, [catalog, group, q]);

  const toggleButton = (r: UnifiedAsset) => {
    const on = r.wall_enabled;
    return (
      <button
        onClick={() => void toggleVisible(r)}
        disabled={Boolean(r.synthetic) || busy === r.id}
        className={`flex shrink-0 items-center gap-1 rounded px-2 py-1 text-[11px] transition-colors disabled:opacity-40 ${
          on
            ? "bg-emerald-400/15 text-emerald-300 hover:bg-emerald-400/25"
            : "bg-white/5 text-mist-200 hover:bg-white/10"
        }`}
        title={on ? "关闭后在作品墙网格隐藏该模型" : "开启后在作品墙网格显示该模型"}
        aria-label={`${on ? "隐藏" : "显示"} ${r.name}`}
      >
        {on ? <Eye size={12} /> : <EyeOff size={12} />}
        {on ? "显示中" : "已隐藏"}
      </button>
    );
  };

  const actionButtons = (r: UnifiedAsset) => (
    <div className="flex shrink-0 items-center gap-1">
      {r.available && r.playUrl && (
        <a
          href={r.playUrl}
          target="_blank"
          rel="noreferrer"
          aria-label="播放"
          className={`flex items-center rounded bg-emerald-400/15 p-1.5 text-emerald-300 hover:bg-emerald-400/25`}
          title="播放：在引擎 / 原厂播放器中打开"
        >
          <Play size={13} />
        </a>
      )}
      {r.caseInfo && (
        r.caseInfo.has_source ? (
          <button
            onClick={() => void startJob("build", r.caseInfo as RealCase)}
            aria-label="转码"
            className="flex items-center rounded bg-amber-400/15 p-1.5 text-amber-300 hover:bg-amber-400/25"
            title="转码：解码 + SH 转码 + 生成引擎 ONNX（约 1–3 分钟）"
          >
            <Hammer size={13} />
          </button>
        ) : (
          <button
            onClick={() => void startJob("fetch", r.caseInfo as RealCase)}
            aria-label="下载"
            className="flex items-center rounded bg-sky-400/15 p-1.5 text-sky-300 hover:bg-sky-400/25"
            title="下载：从 4DV 官方公开 demo 补下高清档（Range 续传，断点可重跑）"
          >
            <Download size={13} />
          </button>
        )
      )}
      {r.caseInfo?.official_url && (
        <a
          href={r.caseInfo.official_url}
          target="_blank"
          rel="noreferrer"
          className="rounded bg-white/5 px-2 py-1 text-mist-200 hover:bg-white/10"
          title="需要联网：4DV 官方播放器"
        >
          <ExternalLink size={12} />
        </a>
      )}
    </div>
  );

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader title="真实 4DGS 资产库" />

      {err && (
        <div className="mt-3 flex items-center gap-2 rounded-lg bg-rose-400/10 px-3 py-2 text-xs text-rose-300">
          <CircleAlert size={14} /> {err}
        </div>
      )}

      {/* 作品墙展示控制 + 双视图：同一份 catalog，不再上下堆两套布局 */}
      <section className="mt-5 overflow-hidden rounded-xl border border-white/5 bg-white/[0.02]">
        {/* 单行工具栏：标题 / 统计 / 筛选 / 搜索 / 字段说明 / 视图切换，避免上下两行空转 */}
        <div className="flex flex-wrap items-center gap-2 border-b border-white/5 px-3 py-2">
          <div
            className="shrink-0 text-xs font-medium text-mist-100"
            title="关闭的模型不在作品墙网格显示；状态持久保存，刷新后仍生效。"
          >作品墙展示控制</div>
          <span className="shrink-0 rounded bg-emerald-400/15 px-2 py-0.5 text-[11px] text-emerald-300">
            {visibility.shown}/{visibility.valid_total} 显示中
          </span>
          <select
            value={group}
            onChange={(e) => setGroup(e.target.value)}
            className="rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-xs text-mist-200 focus:border-primary/50 focus:outline-none"
            aria-label="按来源筛选资产"
          >
            <option value="all">全部来源</option>
            {groups.map((g) => <option key={g} value={g}>{g}</option>)}
          </select>
          <div className="relative">
            <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-mist-200/60" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜索资产 / 中文名"
              className="w-44 rounded-lg border border-white/10 bg-white/5 py-1 pl-8 pr-2.5 text-xs text-mist-100 placeholder:text-mist-200/50 focus:border-primary/50 focus:outline-none"
            />
          </div>
          <span className="shrink-0 text-[11px] text-mist-200/50">当前 {filtered.length} 项</span>

          <div className="ml-auto flex shrink-0 items-center gap-2">
            <details className="relative rounded-lg border border-white/5 bg-black/20 px-2 py-1">
              <summary className="cursor-pointer text-[11px] text-mist-200/70">技术字段干嘛用？</summary>
              <div className="absolute right-0 top-full z-20 mt-1 w-80 space-y-1 rounded-lg border border-white/10 bg-[#0d1020] p-3 text-[11px] leading-relaxed text-mist-200/80 shadow-xl">
                <p><b className="text-mist-100">源数据</b>：本地 4DV 高清档是否补齐、多少 MB / 几段，是转码的输入。</p>
                <p><b className="text-mist-100">引擎资产</b>：已生成的 ONNX 点数；有点数才可在引擎中播放。</p>
                <p><b className="text-mist-100">时长</b>：官方案例片长，决定时间轴范围。</p>
                <p><b className="text-mist-100">球谐</b>：deg2=8 系数、deg3=15 系数；非零比例越高，转视角高光越完整。</p>
              </div>
            </details>
            <div className="flex items-center rounded-lg border border-white/10 bg-black/20 p-0.5">
              <button
                onClick={() => setView("cards")}
                aria-pressed={view === "cards"}
                className={`flex items-center gap-1 rounded-md px-2 py-1 text-[11px] transition-colors ${
                  view === "cards" ? "bg-primary/20 text-primary" : "text-mist-200/70 hover:bg-white/5"
                }`}
              >
                <LayoutGrid size={13} /> 卡片墙
              </button>
              <button
                onClick={() => setView("table")}
                aria-pressed={view === "table"}
                className={`flex items-center gap-1 rounded-md px-2 py-1 text-[11px] transition-colors ${
                  view === "table" ? "bg-primary/20 text-primary" : "text-mist-200/70 hover:bg-white/5"
                }`}
              >
                <List size={13} /> 技术清单
              </button>
            </div>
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
          <div className="mx-4 mt-2 flex items-center gap-2 rounded bg-rose-400/10 px-2 py-1.5 text-[11px] text-rose-300">
            <CircleAlert size={12} /> {visErr}
          </div>
        )}

        {view === "cards" ? (
          <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {filtered.map((r) => {
              const on = r.wall_enabled;
              return (
                <article
                  key={r.id}
                  className={`overflow-hidden rounded-xl border transition-colors ${
                    on ? "border-white/10 bg-white/[0.03]" : "border-white/5 bg-black/30 opacity-60"
                  }`}
                >
                  <div className="relative aspect-[16/9] w-full bg-black">
                    {r.poster ? (
                      <img src={r.poster} alt="" loading="lazy" className="h-full w-full object-cover" />
                    ) : (
                      <div className="flex h-full items-center justify-center text-[11px] text-mist-200/40">无海报</div>
                    )}
                    <div className="absolute inset-x-0 top-0 flex items-start justify-between gap-2 p-2">
                      <span className="rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-mist-200 backdrop-blur">
                        {groupShort(r.group)}{r.has_audio || r.audio ? " · ♪" : ""}
                      </span>
                      {toggleButton(r)}
                    </div>
                    <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/95 via-black/85 to-transparent px-3 pb-2 pt-8">
                      <div className="flex items-end justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium text-white drop-shadow" title={r.title}>{r.name}</div>
                          <div className="truncate text-[10px] text-mist-200/80">
                            {[r.points, r.durationLabel]
                              .filter((x) => x && x !== "—").join(" · ") || "暂无转码信息"}
                          </div>
                        </div>
                        <div className="shrink-0 pb-0.5">{actionButtons(r)}</div>
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="overflow-x-auto p-4">
            <table className="w-full min-w-[960px] text-left text-xs">
              <thead className="bg-white/5 text-[11px] uppercase tracking-wide text-mist-200/70">
                <tr>
                  <th className="px-3 py-2">资产</th>
                  <th className="px-3 py-2">源数据</th>
                  <th className="px-3 py-2">引擎资产</th>
                  <th className="px-3 py-2">时长</th>
                  <th className="px-3 py-2">球谐</th>
                  <th className="px-3 py-2">展示</th>
                  <th className="px-3 py-2 text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((r) => (
                  <tr key={r.id} className={`border-t border-white/5 hover:bg-white/[0.03] ${r.wall_enabled ? "" : "opacity-60"}`}>
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-2">
                        <span className="block h-9 w-14 shrink-0 overflow-hidden rounded bg-black">
                          {r.poster ? <img src={r.poster} alt="" loading="lazy" className="h-full w-full object-cover" /> : null}
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate font-medium text-mist-100" title={r.title}>{r.name}</span>
                          <span className="block truncate text-[10px] text-mist-200/50">{groupShort(r.group)} · {r.id}</span>
                        </span>
                      </div>
                    </td>
                    <td className="px-3 py-2">{r.sourceLabel}</td>
                    <td className="px-3 py-2">{r.available ? r.points : "未转码"}</td>
                    <td className="px-3 py-2 text-mist-200/80">{r.durationLabel}</td>
                    <td className="px-3 py-2 text-mist-200/80">{r.shLabel}</td>
                    <td className="px-3 py-2">{toggleButton(r)}</td>
                    <td className="px-3 py-2"><div className="flex justify-end">{actionButtons(r)}</div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {filtered.length === 0 && (
          <div className="p-6 text-center text-[11px] text-mist-200/50">没有匹配的资产，换个筛选或搜索词试试。</div>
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
            <button onClick={() => void load()} className="flex items-center gap-1 rounded bg-white/5 px-2 py-1 text-mist-200 hover:bg-white/10">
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
