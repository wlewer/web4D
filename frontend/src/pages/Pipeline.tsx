import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "@/api/client";
import { useAppStore } from "@/store/useAppStore";
import PageShell from "@/components/crud/PageShell";
import DataTable, { type Column } from "@/components/crud/DataTable";
import type { Asset, GenerationRun, PipelineTask } from "@/types";

const STATUS_COLOR: Record<string, string> = {
  done: "bg-green-500/15 text-green-400",
  running: "bg-blue-500/15 text-blue-400",
  pending: "bg-amber-500/15 text-amber-400",
  failed: "bg-red-500/15 text-red-400",
};

export default function Pipeline() {
  const tasks = useAppStore((s) => s.tasks);
  const assets = useAppStore((s) => s.assets);
  const loadTasks = useAppStore((s) => s.loadTasks);
  const loadAssets = useAppStore((s) => s.loadAssets);
  const [runs, setRuns] = useState<GenerationRun[]>([]);
  const navigate = useNavigate();

  useEffect(() => {
    const loadRuns = () => {
      api
        .listRuns()
        .then(({ data }) => setRuns(data))
        .catch(() => setRuns([]));
    };
    loadTasks();
    loadAssets();
    loadRuns();
    const t = setInterval(() => {
      loadTasks();
      loadAssets();
      loadRuns();
    }, 4000);
    return () => clearInterval(t);
  }, [loadTasks, loadAssets]);

  const taskColumns: Column<PipelineTask>[] = [
    { key: "stage", title: "阶段" },
    {
      key: "status",
      title: "状态",
      render: (r) => (
        <span className={`rounded-full px-2 py-0.5 text-xs ${STATUS_COLOR[r.status] ?? ""}`}>
          {r.status}
        </span>
      ),
    },
    { key: "backend", title: "引擎" },
    {
      key: "progress",
      title: "进度",
      render: (r) => (
        <div className="h-1.5 w-28 overflow-hidden rounded-full bg-white/10">
          <div
            className="h-full bg-gradient-to-r from-primary to-primary-violet"
            style={{ width: `${Math.round(r.progress * 100)}%` }}
          />
        </div>
      ),
    },
    {
      key: "log",
      title: "日志",
      render: (r) => <span className="text-xs text-mist-200">{r.log || "—"}</span>,
    },
  ];

  const assetColumns: Column<Asset>[] = [
    { key: "name", title: "名称" },
    { key: "kind", title: "类型" },
    { key: "status", title: "状态" },
  ];

  const runColumns: Column<GenerationRun>[] = [
    {
      key: "run_id",
      title: "Run ID",
      render: (r) => <span className="font-mono text-xs">{r.run_id}</span>,
    },
    { key: "backend", title: "引擎" },
    {
      key: "status",
      title: "状态",
      render: (r) => (
        <span className={`rounded-full px-2 py-0.5 text-xs ${STATUS_COLOR[r.status] ?? ""}`}>
          {r.status}
        </span>
      ),
    },
    {
      key: "progress",
      title: "进度",
      render: (r) => (
        <div className="h-1.5 w-24 overflow-hidden rounded-full bg-white/10">
          <div
            className="h-full bg-gradient-to-r from-primary to-primary-violet"
            style={{ width: `${Math.round(r.progress * 100)}%` }}
          />
        </div>
      ),
    },
    {
      key: "created_at",
      title: "时间",
      render: (r) => (
        <span className="text-xs text-mist-200">
          {new Date(r.created_at).toLocaleString()}
        </span>
      ),
    },
  ];

  return (
    <PageShell
      title="管线看板"
      subtitle="编排层任务流（ingest → generate → package）。列表由通用 DataTable 驱动，新增资源无需重写表格。"
    >
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div>
          <div className="mb-3 text-sm font-medium text-mist-100">任务流</div>
          <DataTable<PipelineTask>
            columns={taskColumns}
            data={tasks}
            empty="暂无任务，去「虚拟采集棚」点击运行生成。"
          />
        </div>
        <div>
          <div className="mb-3 text-sm font-medium text-mist-100">产出资产</div>
          <DataTable<Asset>
            columns={assetColumns}
            data={assets}
            empty="还没有 4D 资产。"
            onRowClick={(asset) => {
              if (asset.kind !== "video_matrix") return;
              navigate(
                `/player?project=${encodeURIComponent(asset.project_id)}&asset=${encodeURIComponent(asset.id)}`
              );
            }}
            rowActions={(asset) =>
              asset.kind === "video_matrix" ? (
                <span className="text-xs text-primary">打开 →</span>
              ) : (
                <span className="text-xs text-mist-200">源素材</span>
              )
            }
          />
        </div>
      </div>
      <div className="mt-6">
        <div className="mb-3 text-sm font-medium text-mist-100">运行历史（不可变）</div>
        <DataTable<GenerationRun>
          columns={runColumns}
          data={runs}
          empty="暂无运行历史。"
        />
      </div>
    </PageShell>
  );
}
