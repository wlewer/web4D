import { useState } from "react";
import { ExternalLink } from "lucide-react";
import { LAB_URL } from "@/lib/endpoints";

/**
 * 资产实验室（控制台内页）：网格/GLB 仍由 Three.js 实验室承载，
 * 这里用同源 iframe 嵌入以保留左侧菜单，不再新开页签丢导航。
 * 4DGS 资产请回到「4DGS 作品墙」。
 */
export default function Lab() {
  const [ready, setReady] = useState(false);
  return (
    <div className="relative h-[calc(100vh-32px)] overflow-hidden rounded-xl border border-white/5 bg-black">
      {/* 实验室自带页头/页签；控制台不再重复标题，最大化画布 */}
      <div className="relative h-full min-h-0">
        {!ready && (
          <div className="absolute inset-0 grid place-items-center text-xs text-mist-200/60">
            加载资产实验室…
          </div>
        )}
        <iframe
          src={`${LAB_URL}?embed=1`}
          title="资产实验室"
          allow="autoplay; fullscreen"
          onLoad={() => setReady(true)}
          className="h-full w-full border-0"
        />
      </div>
      <a
        href={LAB_URL}
        target="_blank"
        rel="noreferrer"
        className="absolute bottom-3 right-3 z-10 flex items-center gap-1.5 rounded-lg border border-white/10 bg-black/60 px-2.5 py-1.5 text-xs text-mist-200 backdrop-blur hover:bg-white/10"
      >
        新窗口 <ExternalLink size={12} />
      </a>
    </div>
  );
}
