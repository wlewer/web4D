import type { ReactNode } from "react";

/** 页面骨架：标题 + 副标题 + 右侧操作区 + 内容区。所有列表/详情页共用，避免重复布局。 */
export default function PageShell({
  title,
  subtitle,
  actions,
  children,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="mx-auto max-w-6xl">
      <div className="flex items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold neon-text">{title}</h1>
          {subtitle && <p className="mt-1 text-sm text-mist-200">{subtitle}</p>}
        </div>
        {actions}
      </div>
      <div className="mt-5">{children}</div>
    </div>
  );
}
