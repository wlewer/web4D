import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, Play, Search, X, ArrowLeft } from "lucide-react";
import Chip, { type ChipTone } from "@/components/Chip";
import { LAB_URL } from "@/lib/endpoints";

/** 4DGS 作品墙（控制台内页）：数据来自统一资产目录 /api/v1/asset-catalog（唯一真源）。 */
type CatalogItem = {
  id: string; group: string; kind: "4dgs" | "avatar" | "mesh" | "mesh-anim" | "stream";
  renderer: "engine" | "three" | "iframe"; title: string; poster: string; url: string;
  duration: number; points: string; sh: { deg?: number; coeffs?: number } | null;
  segments: number; fix?: string | null; audio?: string; source?: string; license?: string;
  window_seconds?: number; total_seconds?: number; sequence?: string | null;
  sequence_error?: string | null;
  available: boolean;
};
type Card = {
  id: string; name: string; group: string; kind: "4dgs" | "avatar" | "stream"; renderer: "engine" | "iframe";
  poster: string; url: string; meta: string; chips: { label: string; tone: ChipTone }[];
};

export default function Wall() {
  const [cards, setCards] = useState<Card[]>([]);
  const [err, setErr] = useState("");
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<"all" | "4dgs" | "avatar" | "stream">("all");
  const [active, setActive] = useState<string | null>(null);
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
          .filter((x) => x.available && x.renderer !== "three")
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
            name: x.title,
            group: x.group,
            kind: isIframe ? "stream" : x.kind === "avatar" ? "avatar" : "4dgs",
            renderer: isIframe ? "iframe" : "engine",
            poster: x.poster,
            url,
            meta: isIframe
              ? [x.points, "原厂 PlayCanvas 渲染"].filter(Boolean).join(" · ")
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
                ].filter(Boolean).join(" · ")),
            chips: isIframe
              ? [
                  { label: "原厂私有流 · 非高斯", tone: "amber" as const },
                  { label: "iframe 嵌入", tone: "blue" as const },
                ]
              : [
                  x.kind === "avatar"
                    ? { label: "3D 动态 · 骨骼高斯", tone: "violet" as const }
                    : { label: "4DGS · 真高斯", tone: "green" as const },
                  { label: "WebGPU 引擎", tone: "blue" as const },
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
      (kind === "all" || c.kind === kind) && (!s || c.name.toLowerCase().includes(s))
    );
  }, [cards, q, kind]);

  const groups = useMemo(() => {
    const m = new Map<string, Card[]>();
    for (const c of filtered) m.set(c.group, [...(m.get(c.group) ?? []), c]);
    return [...m.entries()];
  }, [filtered]);

  const activeCard = cards.find((c) => c.id === active) ?? null;

  const close = useCallback(() => setActive(null), []);

  useEffect(() => {
    if (!activeCard) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", onKey); document.body.style.overflow = prev; };
  }, [activeCard, close]);

  useEffect(() => {
    if (!active) return;
    const el = railRef.current?.querySelector<HTMLElement>(`[data-id="${active}"]`);
    el?.scrollIntoView({ block: "center" });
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
      {/* 紧凑头部：标题 + 筛选 + 搜索一行（原先两行长说明/实验室按钮占掉整块首屏） */}
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-2 text-2xl font-semibold neon-text">4DGS 作品墙</h1>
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

      {groups.map(([group, list]) => (
        <section key={group} className="mt-6">
          <div className="mb-2 flex items-center gap-2">
            <h2 className="text-sm font-medium text-mist-100">{group}</h2>
            <span className="text-[11px] text-mist-200/60">{list.length}</span>
          </div>
          <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4">
            {list.map((c) => (
              <button
                key={c.id}
                onClick={() => setActive(c.id)}
                className="group overflow-hidden rounded-xl border border-white/5 bg-white/[0.03] text-left transition-colors hover:border-primary/40"
                title={c.meta}
              >
                <div className="aspect-[4/3] w-full bg-black">
                  {c.poster ? (
                    <img src={c.poster} alt={`${c.name} 海报`} loading="lazy" className="h-full w-full object-cover" />
                  ) : (
                    <div className="flex h-full items-center justify-center text-[11px] text-mist-200/40">无海报</div>
                  )}
                </div>
                <div className="p-3">
                  <div className="truncate text-sm font-medium">{c.name}</div>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {c.chips.map((ch) => <Chip key={ch.label} tone={ch.tone}>{ch.label}</Chip>)}
                  </div>
                  <div className="mt-1.5 truncate text-[11px] text-mist-200/60">{c.meta}</div>
                </div>
              </button>
            ))}
          </div>
        </section>
      ))}

      {activeCard && (
        <div className="fixed inset-0 z-50 flex flex-col bg-black">
          <header className="flex items-center gap-3 border-b border-white/10 bg-black/80 px-4 py-2.5">
            <button
              onClick={close}
              className="flex items-center gap-1 rounded-lg border border-white/10 px-2.5 py-1.5 text-xs text-mist-200 hover:bg-white/5"
            >
              <ArrowLeft size={13} /> 返回作品墙
            </button>
            <div className="min-w-0 truncate text-sm font-medium">{activeCard.name}</div>
            <div className="hidden items-center gap-1.5 sm:flex">
              {activeCard.chips.map((ch) => <Chip key={ch.label} tone={ch.tone}>{ch.label}</Chip>)}
            </div>
            <div className="ml-auto flex items-center gap-2">
              <a
                href={activeCard.url}
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-1 rounded-lg border border-white/10 px-2.5 py-1.5 text-xs text-mist-200 hover:bg-white/5"
              >
                新窗口 <ExternalLink size={12} />
              </a>
              <button onClick={close} aria-label="关闭" className="rounded-lg p-1.5 text-mist-200 hover:bg-white/10">
                <X size={16} />
              </button>
            </div>
          </header>
          <div className="flex min-h-0 flex-1">
            <div className="relative min-w-0 flex-1 bg-black">
              <iframe
                key={activeCard.id}
                src={activeCard.url}
                title={`${activeCard.name} 渲染`}
                allow="autoplay; fullscreen"
                className="absolute inset-0 h-full w-full border-0"
              />
              <div className="pointer-events-none absolute bottom-4 left-4 max-w-sm rounded-lg border border-white/10 bg-black/70 p-3 text-[11px] leading-relaxed text-mist-200 backdrop-blur">
                <div className="text-xs font-medium text-mist-100">{activeCard.name}</div>
                <div className="mt-1">{activeCard.meta}</div>
                <div className="mt-1 text-mist-200/70">
                  {activeCard.kind === "stream"
                    ? "Gracia 原厂渲染器（PlayCanvas）· 私有流非高斯容器"
                    : "自研 WebGPU 引擎 · GPU 时间求值（motion.bin）/门控"}
                </div>
              </div>
            </div>
            <aside ref={railRef} className="hidden w-40 shrink-0 overflow-y-auto border-l border-white/10 bg-black/60 p-2 lg:block">
              {filtered.map((c) => (
                <button
                  key={c.id}
                  data-id={c.id}
                  onClick={() => setActive(c.id)}
                  className={`mb-1.5 block w-full overflow-hidden rounded-lg border text-left transition-colors ${
                    c.id === active ? "border-primary/60" : "border-white/10 hover:border-white/25"
                  }`}
                  title={c.name}
                >
                  <div className="aspect-[4/3] w-full bg-black">
                    {c.poster ? <img src={c.poster} alt="" className="h-full w-full object-cover" /> : null}
                  </div>
                  <div className="truncate px-1.5 py-1 text-[10px] text-mist-200">{c.name}</div>
                </button>
              ))}
            </aside>
          </div>
        </div>
      )}

      <div className="mt-8 rounded-xl border border-white/5 bg-white/[0.02] p-4 text-[11px] leading-relaxed text-mist-200/70">
        <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-mist-100"><Play size={12} /> 渲染支持说明</div>
        自研 WebGPU 引擎统一渲染：<b className="text-emerald-300">4DGS</b>（逐点运动 + μt/σT 时间门控、ONNX+motion.bin 分段流式）与
        <b className="text-violet-300"> 3D 动态骨骼高斯</b>（Neural Avatar，逐帧姿势推理）；静态 3DGS 走同一高斯管线。
        <b className="text-amber-300"> Gracia 组</b>为原厂私有流（非高斯容器），仅 iframe 嵌入原厂渲染器，不参与高斯引擎。
        网格 GLB 属非高斯资产，在「资产实验室」用 Three.js 预览，不混入本墙。
      </div>
    </div>
  );
}
