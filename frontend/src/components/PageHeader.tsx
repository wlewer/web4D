import type { ReactNode } from "react";

/** 统一页面头部：标题（渐变）+ 说明 + 右侧动作。所有控制台页面共用，避免各页各写一套。 */
export default function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-3xl font-semibold neon-text">{title}</h1>
        {description && <p className="mt-1 text-sm text-mist-200">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}
