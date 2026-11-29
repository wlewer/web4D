import { ReactNode, useEffect, useState } from "react";
import { NavLink } from "react-router-dom";
import type { LucideIcon } from "lucide-react";
import {
  Boxes,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Database,
  ExternalLink,
  Layers,
  LayoutDashboard,
  LayoutGrid,
  NotebookText,
  Projector,
  Server,
} from "lucide-react";
import { LAB_URL } from "@/lib/endpoints";

// 侧栏按「工作流 → 4DGS 研究 → 资料与工具」分组。
// 资产实验室/作品墙是 :5180 下的 /engine 独立页，用 external 标记走 <a>。
type NavItem = { to: string; label: string; icon: LucideIcon; external?: boolean };
const NAV_GROUPS: Array<{ label: string; items: NavItem[] }> = [
  {
    label: "工作流",
    items: [
      { to: "/", label: "总览", icon: LayoutDashboard },
      { to: "/studio", label: "虚拟采集棚", icon: Boxes },
      { to: "/pipeline", label: "管线看板", icon: Clapperboard },
      { to: "/player", label: "4D 播放器", icon: Projector },
    ],
  },
  {
    label: "4DGS 研究",
    items: [
      { to: "/real4dgs", label: "真实 4DGS 资产库", icon: Database },
      // 作品墙已改为控制台内页（左菜单 + 右网格 + 点开全屏），不再外链跳转。
      { to: "/wall", label: "4DGS 作品墙", icon: LayoutGrid },
    ],
  },
  {
    label: "资料与工具",
    items: [
      { to: "/registry", label: "技术台账", icon: NotebookText },
      { to: "/services", label: "入口与服务", icon: Server },
    ],
  },
];

// 折叠状态持久化：刷新后保持用户选择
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
                <div className="truncate text-xs text-mist-200">软件定义虚拟采集棚</div>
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

        <nav className="flex flex-col">
          {NAV_GROUPS.map((group, gi) => (
            <div
              key={group.label}
              className={`flex flex-col ${collapsed ? "gap-1.5" : "gap-1"} ${
                gi > 0 ? "mt-3 border-t border-white/5 pt-3" : ""
              }`}
            >
              {!collapsed && (
                <div className="px-3 pb-1 text-[10px] uppercase tracking-wider text-mist-200/60">
                  {group.label}
                </div>
              )}
              {group.items.map(({ to, label, icon: Icon, external }) =>
                external ? (
                  <a
                    key={to}
                    href={to}
                    title={collapsed ? label : undefined}
                    aria-label={label}
                    className={`flex items-center rounded-xl text-sm text-mist-200 transition-colors hover:bg-white/5 hover:text-mist-100 ${
                      collapsed ? "justify-center py-2.5" : "gap-3 px-3 py-2.5"
                    }`}
                  >
                    <Icon size={18} className="shrink-0" />
                    {!collapsed && (
                      <>
                        <span className="truncate">{label}</span>
                        <ExternalLink size={12} className="ml-auto shrink-0 opacity-60" />
                      </>
                    )}
                  </a>
                ) : (
                  <NavLink
                    key={to}
                    to={to}
                    end={to === "/"}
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
                )
              )}
              {gi === NAV_GROUPS.length - 1 && (
                <a
                  href={LAB_URL}
                  target="_blank"
                  rel="noreferrer"
                  title={collapsed ? "资产实验室（5180 /engine）" : undefined}
                  aria-label="资产实验室"
                  className={`flex items-center rounded-xl text-sm text-mist-200 transition-colors hover:bg-white/5 hover:text-mist-100 ${
                    collapsed ? "justify-center py-2.5" : "gap-3 px-3 py-2.5"
                  }`}
                >
                  <Layers size={18} className="shrink-0" />
                  {!collapsed && (
                    <>
                      <span className="truncate">资产实验室</span>
                      <ExternalLink size={12} className="ml-auto shrink-0 opacity-60" />
                    </>
                  )}
                </a>
              )}
            </div>
          ))}
        </nav>

        {!collapsed && (
          <div className="mt-auto rounded-xl bg-white/5 p-3 text-[11px] leading-relaxed text-mist-200">
            一期 · 免训练 4D 视频闭环
            <br />
            二期 · 4DGS 训练增强
            <br />
            <span className="text-mist-200/70">
              唯一入口 :5180 · 内部 API :8001
              <br />
              /engine /dv /gracia 同源挂载
            </span>
          </div>
        )}
      </aside>
      <main className="min-w-0 flex-1 overflow-auto p-4">{children}</main>
    </div>
  );
}
