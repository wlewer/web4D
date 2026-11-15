import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Plus, ArrowRight } from "lucide-react";
import { useAppStore } from "@/store/useAppStore";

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
      <h1 className="text-3xl font-semibold neon-text">总览</h1>
      <p className="mt-1 text-sm text-mist-200">
        用生成式 AI 把「物理相机阵列 + 4D 高斯训练」重构为可自由拖拽的 4D 影像。
      </p>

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
    </div>
  );
}
