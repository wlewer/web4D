import PageHeader from "@/components/PageHeader";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowRight, ExternalLink, Plus } from "lucide-react";
import { useAppStore } from "@/store/useAppStore";
import { LAB_URL } from "@/lib/endpoints";
// 总览只挑 6 张有代表性的海报；完整 15 张在资产实验室的海报网格里
const HIGHLIGHT = [
  "ToyCar", "Fox", "Avocado", "SheenTestGrid", "MetalRoughSpheresNoTextures", "CesiumMan",
];

interface IndexAsset {
  name: string;
  category: string;
  spdx: string[];
  attribution_required: boolean;
  poster: string | null;
  animations: number;
  meshes: number;
}
interface AssetIndex {
  total: number;
  category_count: number;
  cc_by_required: number;
  animated: number;
  posters: number;
  assets: IndexAsset[];
}

/** 总览空白区利用：本地资产库的海报墙 + 统计 + 两个入口。
 *  数据来自同源 /models/compliant/INDEX.json（由 tools/attach_posters.py 从 MANIFEST 生成），
 *  不硬编码数量，避免与资产真源漂移；索引缺失时给明确提示而不是静默空白。 */
function AssetGallery() {
  const [idx, setIdx] = useState<AssetIndex | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    fetch("/models/compliant/INDEX.json")
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json() as Promise<AssetIndex>;
      })
      .then((d) => { if (!cancelled) setIdx(d); })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      });
    return () => { cancelled = true; };
  }, []);

  const byName = new Map((idx?.assets ?? []).map((a) => [a.name, a]));
  const picks = HIGHLIGHT.map((n) => byName.get(n)).filter((a): a is IndexAsset => !!a);

  return (
    <section className="glass mt-6 p-5" aria-label="本地合规资产库">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="text-lg font-medium">本地合规资产库 · 海报网格</div>
          <div className="mt-1 text-xs leading-relaxed text-mist-200">
            15 个 Khronos 官方 GLB 全部落盘；海报由本机渲染器对每个模型实拍，
            网格里看到什么，点开预览就是什么。断网可用，零外链、零 Fab 缩略图。
          </div>
        </div>
        <div className="flex shrink-0 gap-2">
          <a
            href={LAB_URL}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1.5 rounded-xl border border-primary/40 bg-primary/10 px-3 py-2 text-xs text-primary transition hover:bg-primary/20"
          >
            打开资产实验室 <ExternalLink size={13} />
          </a>
          <Link
            to="/registry"
            className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs text-mist-100 transition hover:bg-white/10"
          >
            引擎与标准台账 <ArrowRight size={13} />
          </Link>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {picks.map((a) => (
          <a
            key={a.name}
            href={LAB_URL}
            target="_blank"
            rel="noreferrer"
            title={`${a.name} · ${a.category} · ${a.spdx.join(" / ")}`}
            className="group overflow-hidden rounded-xl border border-white/10 bg-white/5 transition hover:border-primary/60"
          >
            {a.poster ? (
              <img
                src={`/models/compliant/${a.poster}`}
                alt={`${a.name} 模型海报`}
                className="block aspect-[4/3] w-full object-cover"
                loading="lazy"
              />
            ) : (
              <div className="flex aspect-[4/3] items-center justify-center text-[10px] text-mist-200">尚未拍摄海报</div>
            )}
            <div className="p-2">
              <div className="truncate text-xs font-medium">{a.name}</div>
              <div className="mt-0.5 truncate text-[10px] text-mist-200">
                {a.category} · {a.attribution_required ? "CC-BY 需署名" : "CC0"}
                {a.animations > 0 ? ` · ${a.animations} clip` : ""}
              </div>
            </div>
          </a>
        ))}
        {picks.length === 0 && (
          <div className="col-span-full rounded-xl bg-white/5 px-4 py-6 text-center text-xs text-mist-200">
            {error
              ? `资产索引未就绪（${error}）：请运行 python tools/attach_posters.py 生成 INDEX.json 与海报镜像。`
              : "正在读取本地资产索引…"}
          </div>
        )}
      </div>

      <div className="mt-4 flex flex-wrap gap-x-6 gap-y-1 border-t border-white/5 pt-3 text-xs text-mist-200">
        <span>GLB 模型 <b className="text-mist-100">{idx?.total ?? "—"}</b></span>
        <span>测试类别 <b className="text-mist-100">{idx?.category_count ?? "—"}</b></span>
        <span>本地海报 <b className="text-mist-100">{idx?.posters ?? "—"}</b></span>
        <span>需 CC-BY 署名 <b className="text-mist-100">{idx?.cc_by_required ?? "—"}</b></span>
        <span>带动画 <b className="text-mist-100">{idx?.animated ?? "—"}</b></span>
        <span className="text-mist-200/70">唯一真源：compliant/MANIFEST.json</span>
      </div>
    </section>
  );
}

export default function Dashboard() {
  const projects = useAppStore((s) => s.projects);
  const createProject = useAppStore((s) => s.createProject);
  const setCurrent = useAppStore((s) => s.setCurrent);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();

  const onAdd = async () => {
    if (!name.trim()) return;
    setBusy(true);
    const p = await createProject(name.trim());
    setBusy(false);
    setName("");
    setCurrent(p.id);
    navigate("/studio");
  };

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title="总览"
        description="用生成式 AI 把「物理相机阵列 + 4D 高斯训练」重构为可自由拖拽的 4D 影像。"
      />

      <div className="glass mt-6 flex flex-col gap-3 p-5 sm:flex-row">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="新建 4D 项目，例如：圣诞小景"
          className="flex-1 rounded-xl border border-white/10 bg-ink-900/60 px-4 py-2.5 text-sm outline-none focus:border-primary"
        />
        <button
          onClick={onAdd}
          disabled={busy}
          className="flex items-center gap-2 rounded-xl bg-gradient-to-r from-primary to-primary-blue px-5 py-2.5 text-sm font-semibold text-ink-900 transition hover:brightness-110 disabled:opacity-50"
        >
          <Plus size={16} /> 创建并进入采集棚
        </button>
      </div>

      <div className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {projects.map((p) => (
          <div key={p.id} className="glass group p-5">
            <div className="text-lg font-medium">{p.name}</div>
            <div className="mt-1 line-clamp-2 text-xs text-mist-200">
              {p.description || "暂无描述"}
            </div>
            <button
              onClick={() => {
                setCurrent(p.id);
                navigate("/studio");
              }}
              className="mt-4 flex items-center gap-1 text-sm text-primary opacity-0 transition group-hover:opacity-100"
            >
              打开 <ArrowRight size={14} />
            </button>
          </div>
        ))}
        {projects.length === 0 && (
          <div className="glass col-span-full p-8 text-center text-sm text-mist-200">
            还没有项目，先在上方创建一个吧。
          </div>
        )}
      </div>

      <AssetGallery />
    </div>
  );
}
