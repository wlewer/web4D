import { useEffect, useState } from "react";
import { BookOpen, Cpu, Layers, Sparkles } from "lucide-react";
import { fetchPage } from "@/api/crud";
import type { Module, ModuleChangelog } from "@/types";

const STAGE_META: Record<string, { label: string; cls: string }> = {
  landed: { label: "已落地", cls: "bg-emerald-400/15 text-emerald-300" },
  in_dev: { label: "开发中", cls: "bg-amber-400/15 text-amber-300" },
  planning: { label: "规划中", cls: "bg-sky-400/15 text-sky-300" },
};

/** 技术台账：每个功能模块一个页签，展示 阶段/开源技术/可优化点/逐版本修复痕迹。 */
export default function TechRegistry() {
  const [modules, setModules] = useState<Module[]>([]);
  const [activeId, setActiveId] = useState("");
  const [logs, setLogs] = useState<ModuleChangelog[]>([]);

  useEffect(() => {
    fetchPage<Module>("/modules").then((p) => {
      setModules(p.items);
      if (p.items.length > 0) setActiveId(p.items[0].id);
    });
  }, []);

  useEffect(() => {
    if (!activeId) return;
    fetchPage<ModuleChangelog>("/module-changelog", { module_id: activeId }).then((p) =>
      setLogs(p.items)
    );
  }, [activeId]);

  const active = modules.find((m) => m.id === activeId);

  return (
    <div className="mx-auto max-w-6xl">
      <h1 className="text-3xl font-semibold neon-text">技术台账</h1>
      <p className="mt-1 text-sm text-mist-200">
        每个功能模块一个页签：阶段 / 开源技术 / 可优化点 / 逐版本修复痕迹。后台
        <code className="mx-1 rounded bg-white/5 px-1.5 py-0.5 text-xs">/api/v1/modules</code>
        可被任何 agent 直接查询，跨会话不丢开发痕迹。
      </p>

      <div className="mt-6 flex flex-wrap gap-2">
        {modules.map((m) => {
          const meta = STAGE_META[m.stage] ?? STAGE_META.planning;
          return (
            <button
              key={m.id}
              onClick={() => setActiveId(m.id)}
              className={`flex items-center gap-2 rounded-xl px-4 py-2 text-sm transition ${
                activeId === m.id
                  ? "bg-primary/20 text-primary shadow-glow"
                  : "glass text-mist-200 hover:text-mist-100"
              }`}
            >
              <Layers size={16} />
              {m.name}
              <span className={`rounded-full px-2 py-0.5 text-[10px] ${meta.cls}`}>
                {meta.label}
              </span>
            </button>
          );
        })}
        {modules.length === 0 && (
          <div className="glass rounded-xl px-4 py-2 text-sm text-mist-200">后台暂无模块记录</div>
        )}
      </div>

      {active && (
        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="glass p-5 lg:col-span-2">
            <div className="flex items-center gap-2 text-xl font-medium">
              <BookOpen size={18} className="text-primary" />
              {active.name}
            </div>
            <p className="mt-2 text-sm leading-relaxed text-mist-100">{active.description}</p>

            <div className="mt-5">
              <div className="mb-2 flex items-center gap-2 text-sm text-mist-200">
                <Cpu size={15} /> 使用开源技术
              </div>
              <div className="flex flex-wrap gap-2">
                {(active.open_source_tech?.libs ?? []).map((lib) => (
                  <span
                    key={lib}
                    className="rounded-lg bg-white/5 px-3 py-1 text-xs text-mist-100"
                  >
                    {lib}
                  </span>
                ))}
              </div>
              {active.open_source_tech?.note && (
                <p className="mt-2 text-xs leading-relaxed text-mist-200">
                  {active.open_source_tech.note}
                </p>
              )}
            </div>

            <div className="mt-5">
              <div className="mb-2 flex items-center gap-2 text-sm text-mist-200">
                <Sparkles size={15} /> 可优化提升点
              </div>
              <p className="text-sm leading-relaxed text-mist-100">
                {active.optimization_notes || "—"}
              </p>
            </div>
          </div>

          <div className="glass p-5">
            <div className="mb-3 text-sm font-medium text-mist-100">版本修复痕迹</div>
            <ol className="relative space-y-4 border-l border-white/10 pl-4">
              {logs.map((l) => (
                <li key={l.id} className="relative">
                  <span className="absolute -left-[21px] top-1 h-2.5 w-2.5 rounded-full bg-primary" />
                  <div className="text-xs font-semibold text-primary">{l.version}</div>
                  <div className="mt-0.5 text-sm text-mist-100">{l.summary}</div>
                  {l.tech_notes && (
                    <div className="mt-1 text-xs leading-relaxed text-mist-200">{l.tech_notes}</div>
                  )}
                </li>
              ))}
              {logs.length === 0 && <li className="text-xs text-mist-200">暂无记录</li>}
            </ol>
          </div>
        </div>
      )}
    </div>
  );
}
