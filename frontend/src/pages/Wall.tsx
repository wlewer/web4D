import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, Play, Search, ArrowLeft } from "lucide-react";
import Chip, { type ChipTone } from "@/components/Chip";

/** 4DGS 作品墙（控制台内页）：数据来自统一资产目录 /api/v1/asset-catalog（唯一真源）。 */
type CatalogItem = {
  id: string; group: string; kind: "4dgs" | "avatar" | "mesh" | "mesh-anim" | "stream";
  renderer: "engine" | "three" | "iframe"; title: string; poster: string; url: string;
  duration: number; points: string; sh: { deg?: number; coeffs?: number } | null;
  segments: number; fix?: string | null; audio?: string; has_audio?: boolean; source?: string; license?: string;
  window_seconds?: number; total_seconds?: number; sequence?: string | null;
  sequence_error?: string | null;
  /** static-3dgs-sequence = Mode C 逐帧静态 3DGS（非 canonical 拟合） */
  mode?: string;
  /** 用户提交时间（ISO）；最新在前排序用 */
  created_at?: string;
  available: boolean;
  /** 完整档（full/）标记：与普通 80 万点档区分。 */
  full?: boolean;
  /** 资产库展示开关；缺省视为 true（后端旧版降级时作品墙不空白）。 */
  wall_enabled?: boolean;
  /** 悬浮 5 秒预览（同源 animated WebP）；无则只显示静态海报。 */
  preview?: string | null;
};
type Card = {
  id: string; name: string; searchKey: string; group: string; kind: "4dgs" | "avatar" | "stream"; renderer: "engine" | "iframe";
  poster: string; preview: string | null; url: string; meta: string; chips: { label: string; tone: ChipTone }[];
  full?: boolean;
};

/** 案例显示名中文化：catalog 保留英文 slug（程序/检索用），界面只显示中文。 */
const NAME_ZH: Record<string, string> = {
  new_jazz: "新爵士", rocket: "火箭", wedding: "婚礼", cat: "猫",
  timtalk: "说话人", corgi: "柯基", dance_color: "彩色舞蹈", dance: "舞蹈",
  jazz: "爵士舞", "ysjf-sjg": "荧光舞", shiku_dtwd: "拾光舞台", timtalk_t1: "说话人·T1",
  mutant: "变异体", hellwarrior: "地狱战士", trex: "霸王龙", hook: "钩爪", standup: "站立",
  "avatar-0007_07": "神经虚拟人",
  Singer: "歌手", Juggler: "杂耍", Doctor: "医生", Cycling: "骑行", Fashion: "时装",
  // Gracia 商店整包作品：清单 title 已是中文，这里兜底英文 slug 检索
  "mint-ko": "格斗", "mint-wheel-of-wonder": "转盘", "mint-the-swing": "秋千",
  "mint-aim-high": "高跃", "mint-day-one-fans": "首批粉丝", "mint-il-pizzaiolo": "披萨师",
  "mint-make-a-wish": "许愿", "mint-awesome-velocity": "极速",
  "mint-checking-joints": "关节检查", "mint-shake-it-till-you-make-it": "尽情舞动",
};
const zhName = (id: string, name: string) => NAME_ZH[id] || NAME_ZH[name] || name;

export default function Wall() {
  const [cards, setCards] = useState<Card[]>([]);
  const [err, setErr] = useState("");
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<"all" | "4dgs" | "avatar" | "stream">("all");
  const [active, setActive] = useState<string | null>(null);
  // 悬浮动态预览：同一时刻只允许一张卡播放，5 秒后自动退回海报；离开立即卸载。
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [previewDone, setPreviewDone] = useState<string | null>(null);
  const railRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        // 不过滤 renderer：高斯（engine）与 Gracia 原厂流（iframe）都要上墙；
        // three 网格仍归资产实验室，不混入。
        const res = await fetch("/api/v1/asset-catalog", { cache: "no-store" });
        if (!res.ok) throw new Error(`asset-catalog HTTP ${res.status}`);
        const data = (await res.json()) as { items?: CatalogItem[]; counts?: Record<string, number> };
        if (!alive) return;
        const out: Card[] = (data.items ?? [])
          .filter((x) => x.available && x.wall_enabled !== false && x.renderer !== "three")
          // 最新提交在前；内置资产 created_at 为空，稳定保持原顺序排在后面。
          .sort((a, b) => (Date.parse(b.created_at || "") || 0) - (Date.parse(a.created_at || "") || 0))
          .map((x) => {
          const deg = x.sh?.deg;
          const isIframe = x.renderer === "iframe";
          let url = x.url;
          if (!isIframe) {
            const u = new URL(x.url, location.origin);
            u.searchParams.set("embed", "1");
            u.searchParams.set("selfplay", "1");
            u.searchParams.set("count", `${x.points}${deg ? ` · deg${deg} SH` : ""}`);
            u.searchParams.set("sh", x.kind === "avatar" ? "逐帧姿势推理" : deg ? `deg${deg} · ${x.sh?.coeffs ?? "?"} 系数` : "DC（源无高阶 SH）");
            url = u.toString();
          }
          return {
            id: x.id,
            name: zhName(x.id, x.title),
            searchKey: `${x.title} ${x.id}`,
            group: x.group,
            kind: isIframe ? "stream" : x.kind === "avatar" ? "avatar" : "4dgs",
            renderer: isIframe ? "iframe" : "engine",
            poster: x.poster,
            preview: x.preview ?? null,
            url,
            full: !!x.full,
            meta: isIframe
              ? [x.points, "原厂 PlayCanvas 渲染", x.has_audio ? "有原声" : "官方无原声"].filter(Boolean).join(" · ")
              : (x.mode === "static-3dgs-sequence"
              ? [
                  x.points,
                  deg ? `deg${deg} SH` : "DC",
                  `${x.segments} 帧 · 逐帧 3DGS · ${Number(x.duration || x.total_seconds || 0).toFixed(1)}s`,
                ].filter(Boolean).join(" · ")
              : (x.sequence
              ? [
                  x.points,
                  deg ? `deg${deg} SH` : x.kind === "avatar" ? "逐帧姿势" : "DC",
                  `全片 ${Number(x.total_seconds || x.duration || 0).toFixed(1)}s`,
                  `${x.segments} 段流式`,
                ].filter(Boolean).join(" · ")
              : [
                  x.points,
                  deg ? `deg${deg} SH` : x.kind === "avatar" ? "逐帧姿势" : "DC",
                  `本段 ${Number(x.duration || 0).toFixed(1)}s`,
                  x.segments > 1 ? `第 1/${x.segments} 段` : "",
                  x.segments > 1 && Number(x.total_seconds || 0) > Number(x.duration || 0)
                    ? `全片 ${Number(x.total_seconds).toFixed(1)}s` : "",
                  x.sequence_error ? "清单异常" : "",
                ].filter(Boolean).join(" · "))),
            chips: isIframe
              ? [
                  ...(x.has_audio
                    ? [{ label: "原声", tone: "green" as const }]
                    : [{ label: "官方无原声", tone: "muted" as const }]),
                  { label: "可旋转 · 可拖时间轴", tone: "blue" as const },
                  { label: "真实采集 4DGS", tone: "green" as const },
                ]
              : [
                  x.mode === "static-3dgs-sequence"
                    ? { label: "逐帧 3DGS · 非拟合", tone: "green" as const }
                    : x.full
                    ? { label: "完整档 · 实验", tone: "amber" as const }
                    : x.kind === "avatar"
                    ? { label: "骨骼高斯 · 非自由视角", tone: "violet" as const }
                    : x.group.startsWith("Visionary")
                      ? { label: "4DGS · 合成数据集", tone: "amber" as const }
                      : { label: "4DGS · 真实采集", tone: "green" as const },
                  { label: "可旋转 · 可拖时间轴", tone: "blue" as const },
                ],
          };
        });
        setCards(out);
        setErr("");
      } catch (e) {
        if (alive) setErr(String(e));
      }
    })();
    return () => { alive = false; };
  }, []);

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    return cards.filter((c) =>
      (kind === "all" || c.kind === kind) && (!s || c.name.toLowerCase().includes(s) || c.searchKey.toLowerCase().includes(s))
    );
  }, [cards, q, kind]);

  const activeCard = cards.find((c) => c.id === active) ?? null;

  /** 5 秒上限：超时后隐藏动画层，鼠标不动也退回海报；重新移入会重播。 */
  useEffect(() => {
    if (!hoverId) return;
    const t = window.setTimeout(() => setPreviewDone(hoverId), 5000);
    return () => window.clearTimeout(t);
  }, [hoverId]);

  const close = useCallback(() => setActive(null), []);

  const activeIndex = activeCard ? filtered.findIndex((c) => c.id === activeCard.id) : -1;
  useEffect(() => {
    if (!activeCard) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { close(); return; }
      if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && filtered.length > 1) {
        const i = filtered.findIndex((c) => c.id === activeCard.id);
        if (i < 0) return;
        const j = (i + (e.key === "ArrowRight" ? 1 : -1) + filtered.length) % filtered.length;
        setActive(filtered[j].id);
      }
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", onKey); document.body.style.overflow = prev; };
  }, [activeCard, close, filtered]);

  useEffect(() => {
    if (!active) return;
    const el = railRef.current?.querySelector<HTMLElement>(`[data-id="${active}"]`);
    el?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [active]);

  const counts = {
    all: cards.length,
    "4dgs": cards.filter((c) => c.kind === "4dgs").length,
    avatar: cards.filter((c) => c.kind === "avatar").length,
    stream: cards.filter((c) => c.kind === "stream").length,
  };

  const filterBtn = (key: "all" | "4dgs" | "avatar" | "stream", label: string) => (
    <button
      onClick={() => setKind(key)}
      className={`rounded-lg border px-2.5 py-1 text-xs transition-colors ${
        kind === key ? "border-primary/50 bg-primary/15 text-primary" : "border-white/10 text-mist-200 hover:bg-white/5"
      }`}
    >
      {label} <span className="opacity-60">{counts[key]}</span>
    </button>
  );

  return (
    <div className="mx-auto max-w-7xl">
      {/* 侧栏已标当前页，卡片自带类型：不再重复页标题/分组标题，网格顶格 */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {filterBtn("all", "全部")}
        {filterBtn("4dgs", "4DGS")}
        {filterBtn("avatar", "骨骼高斯")}
        {filterBtn("stream", "原厂流")}
        <div className="relative ml-auto">
          <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-mist-200/60" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜索案例"
            className="w-44 rounded-lg border border-white/10 bg-white/5 py-1.5 pl-8 pr-2.5 text-xs text-mist-100 placeholder:text-mist-200/50 focus:border-primary/50 focus:outline-none"
          />
        </div>
      </div>

      {err && (
        <div className="mt-4 rounded-lg bg-rose-400/10 px-3 py-2 text-xs text-rose-300">加载失败：{err}</div>
      )}
      {!err && cards.length === 0 && (
        <div className="mt-10 text-center text-sm text-mist-200">加载素材清单…</div>
      )}

      {/* 单一连续网格：分组只用于数据归类，不再各自起一行造成尾行空档 */}
      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4">
        {filtered.map((c) => (
          <button
            key={c.id}
            onClick={() => setActive(c.id)}
            onMouseEnter={() => { setHoverId(c.id); setPreviewDone(null); }}
            onMouseLeave={() => { setHoverId(null); setPreviewDone(null); }}
            onFocus={() => { setHoverId(c.id); setPreviewDone(null); }}
            onBlur={() => { setHoverId(null); setPreviewDone(null); }}
            className="group overflow-hidden rounded-xl border border-white/5 bg-white/[0.03] text-left transition-colors hover:border-primary/40"
            title={`${c.group} · ${c.meta} · 悬浮看 5 秒动态`}
          >
            <div className="relative aspect-[4/3] w-full bg-black">
              {c.poster ? (
                <img src={c.poster} alt={`${c.name} 海报`} loading="lazy" className="h-full w-full object-cover" />
              ) : (
                <div className="flex h-full items-center justify-center text-[11px] text-mist-200/40">无海报</div>
              )}
              {/* 悬浮动态预览：只有命中卡挂载 animated WebP，5 秒后自动退回海报，离开即卸载 */}
              {hoverId === c.id && c.preview && previewDone !== c.id && (
                <>
                  <img
                    src={c.preview}
                    alt=""
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 h-full w-full object-cover"
                  />
                  <span className="pointer-events-none absolute right-2 top-2 rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-mist-200 backdrop-blur">
                    5s 动态
                  </span>
                </>
              )}
              {/* 标题与标识全叠在海报上，不再单独占一行 div */}
              <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/95 via-black/70 to-transparent px-3 pb-2.5 pt-8">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-sm font-medium text-white drop-shadow">{c.name}</span>
                  <Chip tone={c.kind === "avatar" ? "muted" : "green"}>4DGS</Chip>
                  {c.full && <Chip tone="amber">完整</Chip>}
                </div>
              </div>
            </div>
          </button>
        ))}
      </div>

      {activeCard && (
        <div className="fixed inset-0 z-50 bg-black">
          <header className="pointer-events-none absolute left-1/2 top-0 z-20 flex -translate-x-1/2 items-center gap-2 px-4 py-2.5">
            <button
              onClick={close}
              aria-label="返回作品墙"
              title="返回作品墙"
              className="pointer-events-auto flex items-center rounded-lg border border-white/10 bg-black/70 p-1.5 text-mist-200 backdrop-blur hover:bg-white/10"
            >
              <ArrowLeft size={14} />
            </button>
            <div className="pointer-events-auto flex min-w-0 items-center gap-2 rounded-lg border border-white/10 bg-black/70 px-2.5 py-1.5 backdrop-blur">
              <span className="truncate text-sm font-medium text-mist-100">{activeCard.name}</span>
              <Chip tone={activeCard.kind === "stream" ? "amber" : "green"}>4DGS</Chip>
              {activeCard.full && <Chip tone="amber">完整</Chip>}
            </div>
            <div className="pointer-events-auto ml-auto flex items-center gap-2">
              <a
                href={activeCard.url}
                target="_blank"
                rel="noreferrer"
                aria-label="在新窗口打开"
                title="在新窗口打开"
                className="flex items-center rounded-lg border border-white/10 bg-black/70 p-1.5 text-mist-200 backdrop-blur hover:bg-white/10"
              >
                <ExternalLink size={14} />
              </a>
              {/* X 关闭按钮已删：与左侧返回按钮功能重复 */}
            </div>
          </header>
          <div className="absolute inset-0 bg-black">
            <iframe
              key={activeCard.id}
              src={activeCard.url}
              title={`${activeCard.name} 渲染`}
              allow="autoplay; fullscreen"
              className="absolute inset-0 h-full w-full border-0"
            />
            {/* 浮动模型面板：绝对定位覆盖在画布之上，不占布局空间，画布全屏 */}
            {filtered.length > 1 && (
              <div
                ref={railRef}
                className="scrollbar-hide absolute bottom-14 right-3 top-16 z-10 w-[108px] space-y-1.5 overflow-y-auto rounded-xl border border-white/10 bg-black/55 p-1.5 backdrop-blur-md"
              >
                {filtered.map((c) => (
                  <button
                    key={c.id}
                    data-id={c.id}
                    onClick={() => setActive(c.id)}
                    className={`block w-full overflow-hidden rounded-lg border text-left transition-colors ${
                      c.id === active
                        ? "border-primary bg-primary/20"
                        : "border-white/15 hover:border-white/40 hover:bg-white/10"
                    }`}
                    title={c.name}
                  >
                    <span className="relative block aspect-[4/3] w-full bg-black">
                      {c.poster ? <img src={c.poster} alt="" className="h-full w-full object-cover" /> : null}
                      <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/90 via-black/60 to-transparent px-1.5 pb-1 pt-3 text-[10px] font-medium text-white">
                        {c.name}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            )}
            </div>
        </div>
      )}

      <div className="mt-8 rounded-xl border border-white/5 bg-white/[0.02] p-4 text-[11px] leading-relaxed text-mist-200/70">
        <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-mist-100"><Play size={12} /> 渲染支持说明</div>
        <b className="text-emerald-300">可操控立体空间（双轴自由）</b>＝可拖拽视角 + 可拖时间轴的 4DGS：
        <b className="text-emerald-300"> 4DV 真实采集 12 例</b>（逐点运动 + μt/σT 时间门控、ONNX+motion.bin 分段流式）、
        <b className="text-amber-300"> Visionary D-NeRF 合成 5 例</b>（标准测试场景，非真实采集）、
        <b className="text-emerald-300"> Gracia 原厂 5 例</b>（iframe 嵌原厂 PlayCanvas，可旋转+时间轴，4 例带原声）、
        <b className="text-emerald-300"> Gracia 商店整包</b>（从作品页逐个点进去核实有 Stream in 2D + Play 才收录；只有视频预览+VR 的如 Raw Meets Raw 不收）。
        <b className="text-violet-300"> 骨骼高斯</b>（Neural Avatar）只有逐帧姿势推理，非自由视角，单列不混入 4DGS。
        网格 GLB 属非高斯资产，在「资产实验室」预览，不进本墙。
      </div>
    </div>
  );
}
