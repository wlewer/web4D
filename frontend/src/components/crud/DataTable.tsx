import type { ReactNode } from "react";

export interface Column<T> {
  key: string;
  title: string;
  render?: (row: T) => ReactNode;
  className?: string;
}

/**
 * 配置驱动通用表格：项目/资产/任务/引擎等所有列表共用同一组件，
 * 新增资源只需声明 columns，不再手写 N 套表格（直接回应「web3D 后期大量表格重做」痛点）。
 */
export default function DataTable<T extends { id: string }>({
  columns,
  data,
  loading,
  rowActions,
  onRowClick,
  empty,
}: {
  columns: Column<T>[];
  data: T[];
  loading?: boolean;
  rowActions?: (row: T) => ReactNode;
  onRowClick?: (row: T) => void;
  empty?: ReactNode;
}) {
  return (
    <div className="glass overflow-hidden">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-white/10 text-left text-xs uppercase tracking-wide text-mist-200">
            {columns.map((c) => (
              <th key={c.key} className="px-4 py-3 font-medium">
                {c.title}
              </th>
            ))}
            {rowActions && <th className="px-4 py-3 text-right font-medium">操作</th>}
          </tr>
        </thead>
        <tbody>
          {data.map((row) => (
            <tr
              key={row.id}
              onClick={() => onRowClick?.(row)}
              className={`border-b border-white/5 transition hover:bg-white/5 ${
                onRowClick ? "cursor-pointer" : ""
              }`}
            >
              {columns.map((c) => (
                <td key={c.key} className={`px-4 py-3 ${c.className ?? ""}`}>
                  {c.render ? c.render(row) : ((row as Record<string, unknown>)[c.key] as ReactNode)}
                </td>
              ))}
              {rowActions && <td className="px-4 py-3 text-right">{rowActions(row)}</td>}
            </tr>
          ))}
          {data.length === 0 && (
            <tr>
              <td
                colSpan={columns.length + (rowActions ? 1 : 0)}
                className="px-4 py-10 text-center text-mist-200"
              >
                {loading ? "加载中…" : empty ?? "暂无数据"}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
