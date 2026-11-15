import { forwardRef, type ReactNode, type SelectHTMLAttributes } from "react";

const cx = (...parts: Array<string | false | null | undefined>) =>
  parts.filter(Boolean).join(" ");

export type SelectProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, "className"> & {
  /** 左侧图标：用来在视觉上区分"项目 / 生成资产 / 引擎资产"三类下拉 */
  icon?: ReactNode;
  className?: string;
  /** 宽度上限，超长名称靠 title 兜底 */
  maxWidth?: string;
};

/**
 * 暗色下拉框。
 *
 * 只是给原生 <select> 换皮，不接管任何交互：
 * value / onChange / disabled / aria 全部原样透传，所以"选择项目 → 加载资产"
 * 这类联动逻辑一行都不用改。
 *
 * 处理掉的四个原生默认行为：
 *  1. 系统画的箭头跟暗色主题割裂 —— 用 appearance-none 关掉，自己画一个会随
 *     focus 旋转的 chevron；
 *  2. 展开后的选项列表在 Windows Chrome 上是白底黑字 —— 用 [&>option] 强制暗色；
 *  3. 长名称直接硬裁且没有提示 —— 加 truncate + title；
 *  4. disabled 只靠浏览器降透明度，看着像坏了 —— 改成虚线边框 + 明确降饱和。
 */
export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { icon, className, maxWidth = "11rem", children, ...rest },
  ref,
) {
  return (
    <span className={cx("group/select relative inline-flex min-w-0 items-center", className)}>
      {icon && (
        <span
          aria-hidden
          className="pointer-events-none absolute left-2 flex h-4 w-4 items-center justify-center text-mist-200/60 transition-colors group-hover/select:text-mist-100 group-focus-within/select:text-primary"
        >
          {icon}
        </span>
      )}
      <select
        ref={ref}
        {...rest}
        style={{ maxWidth, ...rest.style }}
        className={cx(
          // appearance-none 会让 select 丢掉浏览器给的原生最小宽度，必须自己兜一个，
          // 否则占位文字"选择项目…"会被挤到只剩几个字
          "h-8 w-full min-w-[8.5rem] cursor-pointer appearance-none truncate rounded-lg border border-white/10",
          "bg-ink-900/70 text-xs leading-none text-mist-100",
          "outline-none transition-[border-color,background-color,box-shadow,color] duration-150",
          "hover:border-white/20 hover:bg-ink-800/80",
          "focus-visible:border-primary/60 focus-visible:ring-2 focus-visible:ring-primary/25",
          "disabled:cursor-not-allowed disabled:border-dashed disabled:border-white/10",
          "disabled:bg-ink-900/40 disabled:text-mist-200/50",
          // 未选中时占位文字要弱于已选，靠调用方给 data-empty 标记（纯展示，不碰逻辑）
          "data-[empty]:text-mist-200/60",
          icon ? "pl-7" : "pl-2.5",
          "pr-7",
          "[&>option]:bg-[#0E1219] [&>option]:text-mist-100",
          "[&>option:disabled]:text-mist-200/40",
        )}
      >
        {children}
      </select>
      <svg
        aria-hidden
        viewBox="0 0 12 12"
        className="pointer-events-none absolute right-2 h-3 w-3 text-mist-200/70 transition-transform duration-150 group-focus-within/select:rotate-180 group-focus-within/select:text-primary"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M2.5 4.5 6 8l3.5-3.5" />
      </svg>
    </span>
  );
});

/* ---------------------------------------------------------------------------
 * 下面三个图标只服务于下拉框的"我在选什么"提示，尺寸统一 14x14。
 * 内联而不是上图标库：frontend 没装 lucide，为三个图标引一个依赖不值。
 * ------------------------------------------------------------------------- */

const svgBase = {
  width: 14,
  height: 14,
  viewBox: "0 0 16 16",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.4,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

export const IconFolder = () => (
  <svg {...svgBase}>
    <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.3c.4 0 .8.2 1 .5l.7 1h5A1.5 1.5 0 0 1 14 6v6a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12V4.5Z" />
  </svg>
);

export const IconCube = () => (
  <svg {...svgBase}>
    <path d="M8 1.8 13.4 4.6v6.8L8 14.2 2.6 11.4V4.6L8 1.8Z" />
    <path d="M2.6 4.6 8 7.4l5.4-2.8M8 7.4v6.8" />
  </svg>
);

export const IconLayers = () => (
  <svg {...svgBase}>
    <path d="M8 2 14 5 8 8 2 5l6-3Z" />
    <path d="m2 8 6 3 6-3M2 11l6 3 6-3" />
  </svg>
);
