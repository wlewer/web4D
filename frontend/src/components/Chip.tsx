import type { ReactNode } from "react";

/** 统一状态/类型标签。变体与作品墙/资产库共用一份，禁止各页自造色值。 */
export type ChipTone = "green" | "blue" | "amber" | "violet" | "muted";

const TONES: Record<ChipTone, string> = {
  green: "bg-emerald-400/15 text-emerald-300 border-emerald-400/30",
  blue: "bg-sky-400/15 text-sky-300 border-sky-400/30",
  amber: "bg-amber-400/15 text-amber-300 border-amber-400/30",
  violet: "bg-violet-400/15 text-violet-300 border-violet-400/30",
  muted: "bg-white/5 text-mist-200 border-white/10",
};

export default function Chip({
  tone = "muted",
  children,
  title,
}: {
  tone?: ChipTone;
  children: ReactNode;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] leading-none ${TONES[tone]}`}
    >
      {children}
    </span>
  );
}
