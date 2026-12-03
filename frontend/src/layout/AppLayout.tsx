import { ReactNode, useEffect, useState } from "react";
import { NavLink } from "react-router-dom";
import type { LucideIcon } from "lucide-react";
import {
  ChevronLeft,
  ChevronRight,
  Cpu,
  Database,
  FileCode2,
  Layers,
  LayoutGrid,
  NotebookText,
  Projector,
  UploadCloud,
} from "lucide-react";

// 侧栏只保留 4DGS 主线：看（作品墙）→ 播（播放器）→ 资产（真实 4DGS 库/实验室）。
// 工作室/管线/台账/服务等外围页已移出菜单（路由保留重定向，避免旧书签 404）。
type NavItem = { to: string; label: string; icon: LucideIcon; groupEnd?: boolean };
// 扁平菜单：不加分组小标题（用户明确不要）；用分隔线表达层级
const NAV_ITEMS: NavItem[] = [
  { to: "/wall", label: "4DGS 作品墙", icon: LayoutGrid },
  { to: "/player", label: "4D 播放器", icon: Projector },
  { to: "/real4dgs", label: "真实 4DGS 资产库", icon: Database, groupEnd: true },
  { to: "/submit", label: "4D 资产提交", icon: UploadCloud },
  { to: "/lab", label: "资产实验室", icon: Layers, groupEnd: true },
  // 资料：技术结论页（原实验室 ②③ 迁出，避免页签重复）
  { to: "/docs/engine", label: "引擎与标准", icon: Cpu },
  { to: "/docs/format", label: "格式与调用", icon: FileCode2 },
  { to: "/registry", label: "技术台账", icon: NotebookText },
];

const COLLAPSE_KEY = "web4d.sidebar.collapsed";

export default function AppLayout({ children }: { children: ReactNode }) {
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(COLLAPSE_KEY) === "1";
    } catch {
      return false;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(COLLAPSE_KEY, collapsed ? "1" : "0");
    } catch {
      /* 隐私模式下忽略 */
    }
  }, [collapsed]);

  return (
    <div className="flex h-screen w-screen overflow-hidden">
      <aside
        className={`glass m-3 mr-0 flex shrink-0 flex-col overflow-hidden rounded-2xl transition-[width,padding] duration-200 ease-out ${
          collapsed ? "w-[68px] p-2.5" : "w-60 p-4"
        }`}
      >
        <div
          className={`mb-5 flex items-center ${
            collapsed ? "justify-center" : "justify-between px-1"
          }`}
        >
          {collapsed ? (
            <button
              onClick={() => setCollapsed(false)}
              title="展开侧栏"
              aria-label="展开侧栏"
              className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-primary/25 to-primary-violet/25 text-primary shadow-glow transition-colors hover:from-primary/35 hover:to-primary-violet/35"
            >
              <ChevronRight size={18} />
            </button>
          ) : (
            <>
              <div className="min-w-0">
                <div className="truncate text-xl font-semibold leading-tight neon-text">
                  Web4D
                </div>
              </div>
              <button
                onClick={() => setCollapsed(true)}
                title="折叠侧栏"
                aria-label="折叠侧栏"
                className="shrink-0 rounded-lg p-1.5 text-mist-200 transition-colors hover:bg-white/5 hover:text-primary"
              >
                <ChevronLeft size={18} />
              </button>
            </>
          )}
        </div>

        <nav className={`flex flex-col ${collapsed ? "gap-1.5" : "gap-1"}`}>
          {NAV_ITEMS.map(({ to, label, icon: Icon, groupEnd }) => (
            <div key={to} className="flex flex-col">
              <NavLink
                to={to}
                end={to === "/wall"}
                title={collapsed ? label : undefined}
                aria-label={label}
                className={({ isActive }) =>
                  `flex items-center rounded-xl text-sm transition-colors ${
                    collapsed ? "justify-center py-2.5" : "gap-3 px-3 py-2.5"
                  } ${
                    isActive
                      ? "bg-primary/15 text-primary shadow-glow"
                      : "text-mist-200 hover:bg-white/5 hover:text-mist-100"
                  }`
                }
              >
                <Icon size={18} className="shrink-0" />
                {!collapsed && <span className="truncate">{label}</span>}
              </NavLink>
              {groupEnd && <div className="my-2 border-t border-white/5" />}
            </div>
          ))}
        </nav>
      </aside>
      <main className="min-w-0 flex-1 overflow-auto p-4">{children}</main>
    </div>
  );
}
