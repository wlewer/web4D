import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import * as THREE from "three";
import { api } from "@/api/client";
import { viewBlend } from "@/lib/interp";
import { IconCube, IconFolder, IconLayers, Select } from "@/components/ui/Select";
import type { Asset } from "@/types";

// 真实视频矩阵占位（3 个视角）；替换为 24 路分视角舞蹈视频即获完整 4D
const MATRIX_URLS = ["/demo/1.mp4", "/demo/2.mp4", "/demo/3.mp4"];

// ---- (view,time) 渲染源注册表 -------------------------------------------
// 主画布由哪一种渲染源绘制，全部在此登记；下方模式按钮由这张表生成。
// 阴性对照：删掉 gs 项 → 「4DGS 高斯渲染」按钮消失、iframe 不挂载，
// 且 effMode 回落到 proc，主画布恢复为程序化渲染。
type RenderMode =
  | "proc"
  | "matrix"
  | "manifest"
  | "gs"
  | "dv-rocket"
  | "dv-wedding"
  | "gracia-fashion";
type RenderSource = {
  key: RenderMode;
  label: string;
  action: "mode" | "loadAsset";
  // embed = 外部原厂播放器 iframe（展示真实采集效果，自带播放/拖拽控制）
  // 缺省 = 本播放器内部画布（程序化 / 视频矩阵 / 生成素材 / 自研 4DGS 引擎）
  kind?: "embed";
  embedUrl?: string;
  title?: string;
};
const RENDER_SOURCES: RenderSource[] = [
  { key: "proc", label: "程序生成 4D", action: "mode", title: "本播放器自研程序化 4D 演示" },
  { key: "matrix", label: "真实视频矩阵", action: "mode" },
  { key: "manifest", label: "加载生成素材", action: "loadAsset" },
  {
    key: "gs",
    label: "自研 4DGS 引擎",
    action: "mode",
    kind: "embed",
    title: "内嵌自有 WebGPU + ONNX 4DGS 引擎，本地原生渲染真实婚礼/火箭 HQ 资产（非 iframe 借壳）",
  },
  {
    key: "dv-rocket",
    label: "4DV 火箭（真实）",
    action: "mode",
    kind: "embed",
    embedUrl:
      "http://127.0.0.1:3002/viewer/rocket?nowheel&lang=en&showdemo=4dv&autostart=1",
    title: "4DV 原厂 WebGPU 播放器本地镜像，真实采集火箭 4DGS（需 :3002）",
  },
  {
    key: "dv-wedding",
    label: "4DV 婚礼（真实）",
    action: "mode",
    kind: "embed",
    embedUrl:
      "http://127.0.0.1:3002/viewer/wedding?nowheel&lang=en&showdemo=4dv&autostart=1",
    title: "4DV 原厂 WebGPU 播放器本地镜像，真实采集婚礼 4DGS（需 :3002）",
  },
  {
    key: "gracia-fashion",
    label: "Gracia 时装（原厂·非高斯）",
    action: "mode",
    kind: "embed",
    embedUrl: "http://127.0.0.1:3003/",
    title:
      "Gracia 原厂神经体渲染（fileType=mint v6 / renderer=rigel v4，体积视频范式，非高斯）" +
      "本地镜像；真实采集红裙模特，但格式与自研高斯引擎不兼容，只能原厂 iframe 展示（需 :3003）",
  },
];
const GS_ENABLED = RENDER_SOURCES.some((s) => s.key === "gs");

// 4DGS 渲染源：同源独立服务 :3001，?embed=1 隐藏自身 UI 并交给宿主驱动
const GS_ORIGIN = "http://127.0.0.1:3001";
const GS_LOOP = 4; // 兜底：模型未登记时长时，归一化时间 4 秒走一圈
// 自研引擎各资产的真实时间轴秒数，必须与 4dgs-viewer ASSETS.duration 一致。
// 否则火箭（原厂 34s 相机动画）会被 4s 循环压成 8.5 倍速，看起来"只有一秒钟"。
const GS_MODEL_DURATION: Record<string, number> = {
  proc: 8, real: 11, strict: 11, hq: 11, rocket: 34,
};
const GS_MODELS = [
  { key: "hq", label: "婚礼 HQ（自研引擎本地真渲染）" },
  { key: "rocket", label: "火箭 HQ（自研引擎本地真渲染）" },
  { key: "real", label: "4DV 真实婚礼（降级·对照）" },
  { key: "strict", label: "真实·严格时间窗（降级·对照）" },
  { key: "proc", label: "程序化合成" },
];
const gsFixParam = new URLSearchParams(window.location.search).get("fix");
// 朝向校准开关透传给内嵌引擎：/player?fix=none 即可看到引擎原样（倒立），
// fix=auto（默认）由引擎抵消 opencvCorrection 的 180° 翻转
const gsEmbedUrl = (model: string) =>
  `${GS_ORIGIN}/?model=${model}&embed=1${gsFixParam ? `&fix=${gsFixParam}` : ""}`;
const gsStandaloneUrl = (model: string) =>
  `${GS_ORIGIN}/?model=${model}${gsFixParam ? `&fix=${gsFixParam}` : ""}`;
// 原厂播放器本地镜像（仅本机技术验证）：已注册为 Player 渲染源（dv-rocket / dv-wedding / gracia-fashion）

type Manifest = {
  format: string;
  version: string;
  render_mode?: "frames" | "video-matrix";
  project_id: string;
  engine?: string;
  views: number;
  time_steps?: number;
  fps: number;
  duration_sec: number;
  index?: string[][];
  view_details?: {
    id: string;
    video: string;
    azimuth?: number;
    pose?: Record<string, unknown> | null;
  }[];
  cameras_file?: string | null;
};

export default function Player() {
  const mountRef = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<RenderMode>("proc");
  const [playing, setPlaying] = useState(true);
  const [auto, setAuto] = useState(false);
  const [time, setTime] = useState(0);
  const [view, setView] = useState(0);
  const [duration, setDuration] = useState(10);
  const seekRef = useRef<number | null>(null);
  const viewSeekRef = useRef<number | null>(null);
  const gsFrameRef = useRef<HTMLIFrameElement>(null);
  const [gsModel, setGsModel] = useState<string>("hq");
  // 当前自研引擎资产的真实时长；rAF 闭包从 ref 取值，避免闭包过期
  const gsLoopSec = GS_MODEL_DURATION[gsModel] ?? GS_LOOP;
  const gsLoopRef = useRef(gsLoopSec);
  gsLoopRef.current = gsLoopSec;
  const [gsStatus, setGsStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [gsError, setGsError] = useState("");

  // 下发 (view,time) 给内嵌 4DGS 渲染源；只从 ref 取 contentWindow，闭包过期无影响
  const postToGs = (msg: Record<string, unknown>) => {
    gsFrameRef.current?.contentWindow?.postMessage(
      // v: 嵌入协议版本（4dgs-viewer/src/embed/protocol.ts 的 PROTOCOL_VERSION）。
      // 播放器侧对「缺 v」的旧消息有兼容窗口，但新代码必须显式带上，便于将来并存多版本。
      { __web4d: "host", v: 1, ...msg },
      GS_ORIGIN
    );
  };
  // 有效渲染源：注册表移除 gs 后统一回落，JSX 与渲染循环都用它，避免「按钮没了但画布还隐藏」
  const activeMode: RenderMode = GS_ENABLED || mode !== "gs" ? mode : "proc";
  const activeSource = RENDER_SOURCES.find((s) => s.key === activeMode);
  // 原厂播放器内嵌：iframe 自带播放/拖拽控制，宿主不绘制主画布也不接管时间轴/视角轴
  const isVendorEmbed = activeSource?.kind === "embed" && activeMode !== "gs";

  const manifestRef = useRef<Manifest | null>(null);
  const manifestBaseRef = useRef("");
  const imgsRef = useRef<HTMLImageElement[][]>([]);
  const videosRef = useRef<HTMLVideoElement[]>([]);
  const [searchParams] = useSearchParams();
  const preferredProject = searchParams.get("project") ?? "";
  const preferredAssetRef = useRef(searchParams.get("asset") ?? "");
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [selProject, setSelProject] = useState<string>(preferredProject);
  const [selAsset, setSelAsset] = useState<string>("");
  const [loadErr, setLoadErr] = useState("");
  const [loading, setLoading] = useState(false);
  const [manifestToken, setManifestToken] = useState(0);

  // rAF 循环闭包内读 ref，避免 playing/auto 状态过期导致「暂停/自动环绕」开关失效
  const playingRef = useRef(playing);
  const autoRef = useRef(auto);
  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);
  useEffect(() => {
    autoRef.current = auto;
  }, [auto]);

  // 接收内嵌 4DGS 渲染源的 ready / error 回执（严格校验来源窗口与 origin）
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== GS_ORIGIN) return;
      if (e.source !== gsFrameRef.current?.contentWindow) return;
      const d = e.data;
      if (!d || d.__web4d !== "viewer") return;
      if (d.type === "ready") {
        setGsStatus("ready");
        setGsError("");
      } else if (d.type === "error") {
        setGsStatus("error");
        setGsError(String(d.message ?? "4DGS 渲染器加载失败"));
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  // 进入 gs 模式或换资产 → iframe 重新加载，状态回到连接中
  useEffect(() => {
    if (activeMode === "gs") {
      setGsStatus("loading");
      setGsError("");
    }
  }, [mode, gsModel]);

  // 拉取项目列表，供「加载生成素材」选择真实生成结果
  useEffect(() => {
    api
      .listProjects()
      .then(({ data }) => setProjects(data.items ?? []))
      .catch(() => setProjects([]));
  }, []);

  // 项目切换时只加载该项目已生成的 video_matrix 资产
  useEffect(() => {
    if (!selProject) {
      setAssets([]);
      setSelAsset("");
      return;
    }
    let cancelled = false;
    api
      .listAssets(selProject)
      .then(({ data }) => {
        if (cancelled) return;
        const generated = data.items.filter((a) => a.kind === "video_matrix");
        setAssets(generated);
        const preferred = preferredAssetRef.current;
        preferredAssetRef.current = "";
        setSelAsset((prev) =>
          generated.some((a) => a.id === preferred)
            ? preferred
            : generated.some((a) => a.id === prev)
              ? prev
              : (generated[0]?.id ?? "")
        );
      })
      .catch(() => {
        if (!cancelled) {
          setAssets([]);
          setSelAsset("");
          setLoadErr("生成资产列表加载失败");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selProject]);

  useEffect(() => {
    // 与 JSX 共用同一个有效渲染源，保证阴性对照时回落一致
    const effMode = activeMode;
    // 原厂播放器内嵌：iframe 自带播放/拖拽控制，宿主不绘制主画布、不接管时间轴/视角轴
    const isVendorEmbed =
      RENDER_SOURCES.find((s) => s.key === effMode)?.kind === "embed" &&
      effMode !== "gs";
    const mount = mountRef.current!;
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
    camera.position.z = 1;
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(mount.clientWidth, mount.clientHeight);
    mount.appendChild(renderer.domElement);

    const dyn = document.createElement("canvas");
    const ctx = dyn.getContext("2d")!;
    // 相邻两路视图离屏缓冲，用于视角轴连续交叉淡入（丝滑关键）
    const offA = document.createElement("canvas");
    const offB = document.createElement("canvas");
    const ctxA = offA.getContext("2d")!;
    const ctxB = offB.getContext("2d")!;
    const tex = new THREE.CanvasTexture(dyn);
    tex.minFilter = THREE.LinearFilter;
    const material = new THREE.MeshBasicMaterial({ map: tex });
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
    scene.add(plane);

    // 绘制缓冲的逻辑分辨率跟随容器宽高比：贴图铺满视口时不会被横向拉伸
    // （固定 720×720 铺宽屏会把球拉成椭圆，面板变宽后形变尤其刺眼）
    let DW = 720;
    let DH = 720;
    const syncCanvasSize = () => {
      const w = Math.max(1, mount.clientWidth);
      const h = Math.max(1, mount.clientHeight);
      DH = 720;
      DW = Math.max(360, Math.min(1600, Math.round(720 * (w / h))));
      for (const cv of [dyn, offA, offB]) {
        if (cv.width !== DW) cv.width = DW;
        if (cv.height !== DH) cv.height = DH;
      }
      tex.needsUpdate = true;
    };

    // 以 cover 方式把 1:1 素材画满非 1:1 目标，保宽高比、居中裁切
    const blitCover = (
      c: CanvasRenderingContext2D,
      src: CanvasImageSource,
      sw: number,
      sh: number,
      alpha: number
    ) => {
      c.globalAlpha = alpha;
      if (!sw || !sh) {
        c.drawImage(src, 0, 0, DW, DH);
      } else {
        const k = Math.max(DW / sw, DH / sh);
        const cw = DW / k;
        const ch = DH / k;
        c.drawImage(src, (sw - cw) / 2, (sh - ch) / 2, cw, ch, 0, 0, DW, DH);
      }
      c.globalAlpha = 1;
    };
    syncCanvasSize();

    const TOTAL = 36;
    const PROC_LOOP = 10;
    let total = TOTAL;
    let viewT = 0,
      viewC = 0,
      dragging = false,
      prevX = 0;
    let timeSec = 0,
      last = performance.now();
    const videos: HTMLVideoElement[] = [];
    videosRef.current = videos;

    function setMode(m: RenderMode) {
      videos.forEach((v) => v.remove());
      videos.length = 0;
      if (m === "matrix") {
        MATRIX_URLS.forEach((u) => {
          const v = document.createElement("video");
          v.src = u;
          v.muted = true;
          v.loop = true;
          v.playsInline = true;
          v.preload = "auto";
          v.style.display = "none";
          document.body.appendChild(v);
          videos.push(v);
        });
        const start = () =>
          videos.forEach((v) => {
            if (playingRef.current) void v.play().catch(() => {});
            else v.pause();
          });
        videos.forEach((v, index) => {
          v.addEventListener("loadedmetadata", start, { once: true });
          if (index === 0) {
            v.addEventListener(
              "loadedmetadata",
              () => {
                if (Number.isFinite(v.duration) && v.duration > 0) {
                  setDuration(v.duration);
                }
              },
              { once: true }
            );
          }
        });
        total = MATRIX_URLS.length;
      } else if (m === "manifest") {
        const manifest = manifestRef.current;
        if (manifest?.render_mode === "video-matrix" && manifest.view_details?.length) {
          manifest.view_details.forEach((view, index) => {
            const video = document.createElement("video");
            video.src = manifestBaseRef.current + view.video;
            video.muted = true;
            video.loop = true;
            video.playsInline = true;
            video.preload = "metadata";
            video.style.display = "none";
            document.body.appendChild(video);
            videos.push(video);
            if (index === 0) {
              video.addEventListener(
                "loadedmetadata",
                () => {
                  if (Number.isFinite(video.duration) && video.duration > 0) {
                    setDuration(video.duration);
                  }
                },
                { once: true }
              );
            }
          });
          total = manifest.view_details.length;
          setDuration(manifest.duration_sec);
        } else {
          total = manifest?.views ?? TOTAL;
          setDuration(manifest?.duration_sec ?? 10);
        }
      } else if (m === "gs") {
        total = TOTAL;
        setDuration(gsLoopSec);
      } else {
        total = TOTAL;
        setDuration(PROC_LOOP);
      }
    }
    setMode(effMode);

    const down = (x: number) => {
      dragging = true;
      prevX = x;
    };
    const move = (x: number) => {
      if (!dragging) return;
      const d = x - prevX;
      prevX = x;
      viewT -= (d / (window.innerWidth * 0.5)) * total * 0.15;
      if (viewT >= total) viewT -= total;
      if (viewT < 0) viewT += total;
    };
    const up = () => (dragging = false);
    const onDown = (e: MouseEvent) => down(e.clientX);
    const onMove = (e: MouseEvent) => move(e.clientX);
    const onTouchStart = (e: TouchEvent) => down(e.touches[0].clientX);
    const onTouchMove = (e: TouchEvent) => move(e.touches[0].clientX);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", up);
    window.addEventListener("touchstart", onTouchStart);
    window.addEventListener("touchmove", onTouchMove);
    window.addEventListener("touchend", up);

    function drawProc(c: CanvasRenderingContext2D, vi: number, t: number) {
      const w = c.canvas.width;
      const h = c.canvas.height;
      const R = Math.min(w, h); // 以短边为基准，横屏时几何体不会被拉扁
      const hue = Math.round((vi / total) * 360);
      const g = c.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, `hsl(${hue},45%,14%)`);
      g.addColorStop(1, `hsl(${(hue + 50) % 360},55%,7%)`);
      c.fillStyle = g;
      c.fillRect(0, 0, w, h);
      c.strokeStyle = "rgba(34,211,238,.25)";
      c.beginPath();
      c.arc(w / 2, h / 2, R * 0.208, 0, Math.PI * 2);
      c.stroke();
      const cx = w / 2 + Math.sin((vi / total) * Math.PI * 2) * R * 0.208;
      const cy = h / 2 + Math.sin(t * 2.2) * R * 0.097;
      const r = R * 0.132 + Math.sin(t * 3.1) * R * 0.019;
      const lx = cx + Math.cos((vi / total) * Math.PI * 2 + Math.PI) * r * 0.55;
      const rg = c.createRadialGradient(lx, cy - r * 0.55, R * 0.008, cx, cy, r);
      rg.addColorStop(0, "#fff");
      rg.addColorStop(0.4, "#22D3EE");
      rg.addColorStop(1, "#1A2235");
      c.fillStyle = rg;
      c.beginPath();
      c.arc(cx, cy, r, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = "#E5E7EB";
      c.font = `${Math.round(R * 0.031)}px Poppins, sans-serif`;
      c.fillText(`视角 ${Math.round((vi / total) * 360)}°`, R * 0.033, R * 0.058);
      c.fillText(`时间 ${t.toFixed(1)}s`, R * 0.033, R * 0.103);
    }

    let raf = 0;
    const animate = () => {
      raf = requestAnimationFrame(animate);
      const now = performance.now();
      const dt = (now - last) / 1000;
      last = now;
      if (isVendorEmbed) return; // 原厂播放器内嵌：iframe 自带播放/拖拽控制，宿主不绘制也不接管
      if (seekRef.current !== null) {
        timeSec = Math.max(0, seekRef.current);
        seekRef.current = null;
        for (const video of videos) {
          if (Number.isFinite(video.duration) && video.duration > 0) {
            video.currentTime = Math.min(timeSec, video.duration);
          }
        }
        setTime(timeSec);
      }
      if (viewSeekRef.current !== null) {
        viewT = viewSeekRef.current * total;
        viewSeekRef.current = null;
      }
      if (effMode === "matrix") {
        if (videos[0]?.duration) {
          if (playingRef.current && !dragging) timeSec = videos[0].currentTime;
          videos.forEach((v) => {
            if (Math.abs(v.currentTime - timeSec) > 0.05) v.currentTime = timeSec;
          });
          setTime(timeSec);
        }
      } else if (
        effMode === "manifest" &&
        manifestRef.current?.render_mode === "video-matrix"
      ) {
        const master = videos[0];
        if (master?.duration) {
          if (playingRef.current) {
            if (master.paused) void master.play().catch(() => {});
            timeSec = master.currentTime;
          } else {
            master.pause();
          }
          setTime(timeSec);
        } else if (playingRef.current) {
          timeSec = (timeSec + dt) % Math.max(manifestRef.current.duration_sec, 1e-3);
          setTime(timeSec);
        }
      } else if (effMode === "manifest" && manifestRef.current) {
        if (playingRef.current) timeSec = (timeSec + dt) % Math.max(manifestRef.current.duration_sec, 1e-3);
        setTime(timeSec);
      } else if (effMode === "gs") {
        if (playingRef.current) timeSec = (timeSec + dt) % gsLoopRef.current;
        setTime(timeSec);
      } else {
        if (playingRef.current) timeSec = (timeSec + dt) % PROC_LOOP;
        setTime(timeSec);
      }
      if (autoRef.current && !dragging) {
        viewT += dt * total * 0.08;
        if (viewT >= total) viewT -= total;
      }
      let diff = viewT - viewC;
      if (diff > total / 2) diff -= total;
      if (diff < -total / 2) diff += total;
      viewC += diff * 0.12;

      // 4DGS 渲染源：主画布交给 iframe，宿主每帧把 (view,time) 下发给渲染器。
      // 本帧顶部已排好下一次 rAF，直接 return 即可跳过 Three.js 贴图的绘制。
      if (effMode === "gs") {
        const normalizedView = (((viewC % total) + total) % total) / total;
        setView(normalizedView);
        postToGs({
          type: "frame",
          t: timeSec / gsLoopRef.current,
          view: normalizedView,
          playing: playingRef.current,
        });
        return;
      }

      // 视角轴连续插值：相邻两路视图间 alpha 交叉淡入，拖拽/自动环绕均丝滑无跳变
      // （预烘焙 V×T 矩阵后仅做图像混合，免逐帧重渲染——对比 4DGS 的核心体验优势）
      const { vi0, vi1, alpha } = viewBlend(viewC, total);
      if (
        effMode === "manifest" &&
        manifestRef.current?.render_mode === "video-matrix"
      ) {
        videos.forEach((video, index) => {
          const isActive = index === vi0 || index === vi1;
          const isMaster = index === 0;
          if (isActive) {
            if (playingRef.current && !dragging) {
              if (video.paused) void video.play().catch(() => {});
            } else {
              video.pause();
            }
            if (video.readyState >= 2 && Math.abs(video.currentTime - timeSec) > 0.15) {
              video.currentTime = timeSec;
            }
          } else if (isMaster) {
            if (playingRef.current && video.paused) void video.play().catch(() => {});
            if (!playingRef.current && !video.paused) video.pause();
          } else if (!video.paused) {
            video.pause();
          }
        });
      }
      if (effMode === "matrix") {
        const v0 = videos[vi0];
        const v1 = videos[vi1];
        ctx.clearRect(0, 0, DW, DH);
        if (v0 && v0.readyState >= 2)
          blitCover(ctx, v0, v0.videoWidth, v0.videoHeight, 1);
        if (v1 && v1.readyState >= 2 && alpha > 0.001)
          blitCover(ctx, v1, v1.videoWidth, v1.videoHeight, alpha);
      } else if (
        effMode === "manifest" &&
        manifestRef.current?.render_mode === "video-matrix"
      ) {
        // 真实视频矩阵：同步解码当前视角相邻两路视频，交叉淡入，不做逐帧重渲染
        const v0 = videos[vi0];
        const v1 = videos[vi1];
        ctx.clearRect(0, 0, DW, DH);
        if (v0 && v0.readyState >= 2)
          blitCover(ctx, v0, v0.videoWidth, v0.videoHeight, 1);
        if (v1 && v1.readyState >= 2 && alpha > 0.001)
          blitCover(ctx, v1, v1.videoWidth, v1.videoHeight, alpha);
      } else if (effMode === "manifest" && manifestRef.current) {
        // 真实 .4dv：在 V×T 帧矩阵上做视角轴(viewBlend) + 时间轴 双线性交叉淡入 → 丝滑环视
        const m = manifestRef.current;
        const imgs = imgsRef.current;
        const timeSteps = m.time_steps ?? 1;
        const tF = (timeSec / Math.max(m.duration_sec, 1e-3)) * timeSteps;
        const ti0 = Math.floor(tF) % timeSteps;
        const ti1 = (ti0 + 1) % timeSteps;
        const ta = tF - Math.floor(tF);
        const at = (v: number, t: number) =>
          imgs[((v % m.views) + m.views) % m.views]?.[
            ((t % timeSteps) + timeSteps) % timeSteps
          ];
        ctx.clearRect(0, 0, DW, DH);
        const a00 = (1 - alpha) * (1 - ta);
        const a01 = (1 - alpha) * ta;
        const a10 = alpha * (1 - ta);
        const a11 = alpha * ta;
        const drawAt = (img: HTMLImageElement | undefined, a: number) => {
          if (img && img.complete && img.naturalWidth > 0 && a > 0.001) {
            blitCover(ctx, img, img.naturalWidth, img.naturalHeight, a);
          }
        };
        drawAt(at(vi0, ti0), a00);
        drawAt(at(vi0, ti1), a01);
        drawAt(at(vi1, ti0), a10);
        drawAt(at(vi1, ti1), a11);
      } else {
        drawProc(ctxA, vi0, timeSec);
        drawProc(ctxB, vi1, timeSec);
        ctx.clearRect(0, 0, DW, DH);
        ctx.drawImage(offA, 0, 0);
        if (alpha > 0.001) {
          ctx.globalAlpha = alpha;
          ctx.drawImage(offB, 0, 0);
          ctx.globalAlpha = 1;
        }
      }
      material.map = tex;
      tex.needsUpdate = true;
      renderer.render(scene, camera);
    };
    animate();

    const onResize = () => {
      renderer.setSize(mount.clientWidth, mount.clientHeight);
      syncCanvasSize(); // 缓冲分辨率跟随容器比例，避免画面拉伸
    };
    window.addEventListener("resize", onResize);
    // 侧栏折叠/展开不触发 window.resize，必须观察画布容器自身尺寸，
    // 否则 WebGL canvas 保留旧宽度被拉伸变形。
    const ro = new ResizeObserver(onResize);
    ro.observe(mount);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", up);
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", up);
      window.removeEventListener("resize", onResize);
      videos.forEach((v) => v.remove());
      videosRef.current = [];
      tex.dispose();
      material.dispose();
      plane.geometry.dispose();
      renderer.dispose();
      mount.removeChild(renderer.domElement);
    };
  }, [mode, manifestToken]);

  // 播放/暂停必须作用于视频元素本身，而不只是停止读取 currentTime
  useEffect(() => {
    if (activeMode !== "matrix") return;
    videosRef.current.forEach((video) => {
      if (playing) {
        void video.play().catch(() => {});
      } else {
        video.pause();
      }
    });
  }, [playing, mode]);

  useEffect(() => {
    return () => {
      imgsRef.current.flat().forEach((img) => {
        img.src = "";
      });
      imgsRef.current = [];
    };
  }, []);

  // 加载所选资产：以 asset.manifest_path 为准，兼容旧记录的绝对路径回退。
  const loadGenerated = async () => {
    if (!selProject || !selAsset) {
      setLoadErr("请先选择项目和生成资产");
      return;
    }
    const asset = assets.find((a) => a.id === selAsset);
    if (!asset?.manifest_path) {
      setLoadErr("该资产没有可用的 manifest");
      return;
    }
    setLoading(true);
    setLoadErr("");
    try {
      const manifestUrl =
        asset.manifest_path.startsWith("/") || asset.manifest_path.startsWith("http")
          ? asset.manifest_path
          : `/outputs/${selProject}/manifest.json`;
      const base = manifestUrl.slice(0, manifestUrl.lastIndexOf("/") + 1);
      const mres = await fetch(manifestUrl);
      if (!mres.ok) throw new Error(`manifest ${mres.status}`);
      const m: Manifest = await mres.json();
      if (!Number.isInteger(m.views) || m.views < 1) {
        throw new Error("manifest views is invalid");
      }
      const videoMode = m.render_mode === "video-matrix";
      if (videoMode) {
        if (
          !Array.isArray(m.view_details) ||
          m.view_details.length !== m.views ||
          m.view_details.some((view) => !view?.video)
        ) {
          throw new Error("video manifest view_details is invalid");
        }
      } else {
        const timeSteps = m.time_steps;
        if (
          !Number.isInteger(timeSteps) ||
          (timeSteps ?? 0) < 1 ||
          !Array.isArray(m.index) ||
          m.index.length !== m.views ||
          m.index.some(
            (row) => !Array.isArray(row) || row.length !== timeSteps
          )
        ) {
          throw new Error("frame manifest structure is invalid");
        }
      }

      imgsRef.current.flat().forEach((img) => {
        img.src = "";
      });
      const imgs: HTMLImageElement[][] = [];
      if (!videoMode) {
        const timeSteps = m.time_steps!;
        for (let v = 0; v < m.views; v++) {
          imgs[v] = [];
          for (let t = 0; t < timeSteps; t++) {
            const img = new Image();
            img.decoding = "async";
            img.src = base + m.index![v][t];
            imgs[v][t] = img;
          }
        }
      }
      manifestRef.current = m;
      manifestBaseRef.current = base;
      imgsRef.current = imgs;
      // 已处于 manifest 模式时 setMode 不会触发重建；token 强制重置 total/时间轴/渲染循环
      setManifestToken((value) => value + 1);
      setMode("manifest");
    } catch (error) {
      setLoadErr(
        `加载失败：${error instanceof Error ? error.message : "manifest 不可达"}`
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-2.5">
      {/* 渲染源页签置顶：去掉标题与说明占位，纵向空间全部让给播放器 */}
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <div className="glass flex flex-wrap items-center gap-1 rounded-xl p-1">
          {RENDER_SOURCES.map((s) => (
            <button
              key={s.key}
              onClick={() =>
                s.action === "loadAsset" ? void loadGenerated() : setMode(s.key)
              }
              disabled={s.action === "loadAsset" && (!selAsset || loading)}
              className={`rounded-lg px-3 py-1.5 text-[13px] leading-none transition-colors disabled:opacity-40 ${
                activeMode === s.key
                  ? "bg-primary/15 font-medium text-primary shadow-glow"
                  : "text-mist-200 hover:bg-white/5 hover:text-mist-100"
              }`}
              title={s.title}
            >
              {s.label}
            </button>
          ))}
        </div>
        {GS_ENABLED && activeMode === "gs" && (
          <span
            className={`flex items-center gap-1.5 text-[11px] ${
              gsStatus === "error" ? "text-red-400" : "text-mist-200"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                gsStatus === "ready"
                  ? "bg-primary"
                  : gsStatus === "error"
                    ? "bg-red-400"
                    : "animate-pulse bg-mist-200"
              }`}
            />
            {gsStatus === "ready"
              ? "4DGS 已就绪"
              : gsStatus === "error"
                ? `未连接：${gsError}`
                : "连接中…"}
          </span>
        )}
      </div>

      {/* 工具条：左侧「数据源」组 + 右侧「播放控制」组，统一 h-8，
          窄屏整体换行也不挤压画面。分组只是视觉容器，不改变任何交互。 */}
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {/* 数据源组：三个下拉套同一层浅底，避免"两个长得一样的灰框"分不清谁是谁 */}
        <div className="flex min-w-0 items-center gap-2 rounded-xl border border-white/[0.06] bg-white/[0.025] p-1">
          <Select
            value={selProject}
            onChange={(e) => {
              setSelProject(e.target.value);
              setLoadErr("");
            }}
            icon={<IconFolder />}
            aria-label="项目"
            data-empty={selProject ? undefined : ""}
            title={projects.find((p) => p.id === selProject)?.name || "选择项目"}
          >
            <option value="">选择项目…</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </Select>

          <Select
            value={selAsset}
            onChange={(e) => setSelAsset(e.target.value)}
            disabled={!selProject || assets.length === 0}
            icon={<IconCube />}
            aria-label="生成资产"
            data-empty={selAsset ? undefined : ""}
            title={
              assets.find((a) => a.id === selAsset)?.name
              || (!selProject ? "先选项目" : assets.length ? "选择生成资产" : "暂无生成资产")
            }
          >
            <option value="">
              {!selProject ? "先选项目…" : assets.length ? "选择生成资产…" : "暂无生成资产"}
            </option>
            {assets.map((a) => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
          </Select>

          {GS_ENABLED && activeMode === "gs" && (
            <>
              <Select
                value={gsModel}
                onChange={(e) => setGsModel(e.target.value)}
                icon={<IconLayers />}
                title="切换 4DGS 资产"
                aria-label="4DGS 资产"
              >
                {GS_MODELS.map((m) => (
                  <option key={m.key} value={m.key}>{m.label}</option>
                ))}
              </Select>
              <button
                onClick={() => postToGs({ type: "resetView" })}
                className="h-8 shrink-0 rounded-lg border border-white/10 px-2.5 text-xs text-mist-200 transition-colors hover:bg-white/5 hover:text-mist-100"
                title="把 4DGS 相机复位"
              >
                重置视角
              </button>
            </>
          )}
        </div>

        {/* 播放控制组 */}
        <div className="flex items-center gap-1.5 rounded-xl border border-white/[0.06] bg-white/[0.025] p-1">
          <button
            onClick={() => setPlaying((p) => !p)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-gradient-to-r from-primary to-primary-blue px-3 text-xs font-semibold text-ink-900 transition-shadow hover:shadow-glow"
            title={playing ? "暂停时间轴" : "播放时间轴"}
          >
            {playing ? (
              <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="currentColor" aria-hidden>
                <rect x="4" y="3" width="3" height="10" rx="1" />
                <rect x="9" y="3" width="3" height="10" rx="1" />
              </svg>
            ) : (
              <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="currentColor" aria-hidden>
                <path d="M5 3.4c0-.8.9-1.3 1.5-.9l6.2 4.6c.6.4.6 1.4 0 1.8L6.5 13.5c-.6.4-1.5-.1-1.5-.9V3.4Z" />
              </svg>
            )}
            {playing ? "暂停" : "播放"}
          </button>
          <label className="flex h-8 cursor-pointer select-none items-center gap-1.5 rounded-lg px-2 text-xs text-mist-200 transition-colors hover:bg-white/5">
            <input
              type="checkbox"
              checked={auto}
              onChange={(e) => setAuto(e.target.checked)}
              className="h-3.5 w-3.5 cursor-pointer accent-primary"
            />
            自动环绕
          </label>
        </div>

        {loadErr && <span className="text-[11px] text-red-400">{loadErr}</span>}

        {/* 独立窗口：兜底入口，不再是主渲染路径 */}
        <a
          href={gsStandaloneUrl(gsModel)}
          target="_blank"
          rel="noreferrer"
          className="ml-auto flex h-8 items-center rounded-lg border border-primary/40 px-2.5 text-xs text-primary transition-colors hover:bg-primary/10"
          title="在独立窗口打开当前 4DGS 资产"
        >
          自研引擎独立窗口 ↗
        </a>
      </div>

      {/* 播放器面板：吃掉剩余全部高度；画面区与底部时间轴条分离，画面不被遮挡 */}
      <div className="glass relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="relative min-h-0 flex-1">
          <div
            ref={mountRef}
            className={`canvas-full ${activeMode === "gs" || isVendorEmbed ? "invisible" : ""}`}
          />
          {GS_ENABLED && activeMode === "gs" && (
            <iframe
              ref={gsFrameRef}
              key={gsModel}
              src={gsEmbedUrl(gsModel)}
              title="4DGS 高斯渲染源"
              className="absolute inset-0 z-10 h-full w-full border-0"
              onLoad={() => postToGs({ type: "ping" })}
            />
          )}
          {/* 原厂播放器内嵌：直接把真实采集效果搬进主画布，iframe 自带播放/拖拽控制 */}
          {isVendorEmbed && (
            <iframe
              key={activeMode}
              src={activeSource?.embedUrl}
              title={activeSource?.label ?? "原厂 4DGS 播放器"}
              className="absolute inset-0 z-10 h-full w-full border-0"
            />
          )}
          {!isVendorEmbed && (
            <div className="pointer-events-none absolute bottom-2.5 right-3 z-20 text-[11px] text-mist-200/70">
              {activeMode === "gs"
                ? "🖱️ 画面内拖拽 = 自由环绕 ｜ 时间轴 / 自动环绕 驱动 (view,time)"
                : "🖱️ 按住左右拖动 = 切视角轴 ｜ 播放/暂停 = 控时间轴"}
            </div>
          )}
        </div>

        {/* 双轴控制条：原厂播放器内嵌时自带控制，此处不显示 */}
        {!isVendorEmbed && (
          <div className="flex shrink-0 items-center gap-3 border-t border-white/10 bg-ink-900/50 px-4 py-2">
            <span className="shrink-0 text-[11px] tabular-nums text-mist-200">
              时间 {time.toFixed(1)}s / {duration.toFixed(1)}s
            </span>
            <input
              type="range"
              min={0}
              max={Math.max(0.1, duration)}
              step={0.01}
              value={Math.min(time, Math.max(0.1, duration))}
              onChange={(e) => {
                const next = Number(e.target.value);
                seekRef.current = next;
                setTime(next);
              }}
              className="min-w-[6rem] flex-1"
              aria-label="播放时间轴"
            />
            {GS_ENABLED && activeMode === "gs" && (
              <>
                <span className="shrink-0 text-[11px] tabular-nums text-mist-200">
                  视角 {Math.round(view * 360)}°
                </span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.005}
                  value={view}
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    viewSeekRef.current = next;
                    setView(next);
                  }}
                  className="w-28 shrink-0"
                  aria-label="4DGS 视角轴"
                  title="视角轴（0–360°）"
                />
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
