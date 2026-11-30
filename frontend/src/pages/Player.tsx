import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import * as THREE from "three";
import { api } from "@/api/client";
import { viewBlend, viewBlendByAzimuth, azimuthAt, sharpenViewAlpha } from "@/lib/interp";
import { ENGINE_HOME, GS_ORIGIN, GRACIA_URL, dvEmbedUrl } from "@/lib/endpoints";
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
    embedUrl: dvEmbedUrl("rocket"),
    title: "4DV 原厂 WebGPU 播放器本地镜像，真实采集火箭 4DGS（经 5180 同源挂载 /dv）",
  },
  {
    key: "dv-wedding",
    label: "4DV 婚礼（真实）",
    action: "mode",
    kind: "embed",
    embedUrl: dvEmbedUrl("wedding"),
    title: "4DV 原厂 WebGPU 播放器本地镜像，真实采集婚礼 4DGS（经 5180 同源挂载 /dv）",
  },
  {
    key: "gracia-fashion",
    label: "Gracia 时装（2024旧版·mint v6·私有编码）",
    action: "mode",
    kind: "embed",
    embedUrl: GRACIA_URL,
    title:
      "Gracia 原厂播放器（fileType=mint v6 / renderer=rigel v4）；取证确认是高斯数据（WASM 含 SplatsVS/FS），但容器闭合、无公开解码器" +
      "，只能原厂 iframe 展示（经 5180 同源挂载 /gracia）",
  },
];
const GS_ENABLED = RENDER_SOURCES.some((s) => s.key === "gs");
// 页签短名：仅用于按钮显示，完整说明仍在 s.title（悬停可见）。
// 避免 "Gracia 时装（2024旧版·mint v6·私有编码）" 一个页签占掉整行 1/4。
const TAB_SHORT: Partial<Record<RenderMode, string>> = {
  "gracia-fashion": "Gracia 时装",
  "dv-rocket": "4DV 火箭",
  "dv-wedding": "4DV 婚礼",
  "gs": "自研 4DGS",
};

// 4DGS 渲染源：:5180 同源 /engine 子路径，?embed=1 隐藏自身 UI 并交给宿主驱动。
// GS_ORIGIN 来自 @/lib/endpoints（= 当前控制台 origin），同源后 postMessage 校验更严格。
const GS_LOOP = 4; // 兜底：模型未登记时长时，归一化时间 4 秒走一圈
// 自研引擎各资产的真实时间轴秒数，必须与 4dgs-viewer ASSETS.duration 一致。
// 否则火箭（原厂 34s 相机动画）会被 4s 循环压成 8.5 倍速，看起来"只有一秒钟"。
const GS_MODEL_DURATION: Record<string, number> = {
  // 多段 4DV 案例现为「本段窗口 + motion.bin」资产：hq/cat/timtalk/newjazz 均为 5s
  proc: 8, real: 11, strict: 11, hq: 8, hqfull: 11, rocket: 34, cat: 50, timtalk: 45.7, newjazz: 30,
};
const GS_MODELS = [
  { key: "hq", label: "婚礼 HQ · 80万点 deg2 SH（自研引擎）" },
  { key: "hqfull", label: "婚礼全量 · 169万点 deg2 SH（画质 A/B）" },
  { key: "cat", label: "猫 · 全片 50s（10 段流式 · deg2 SH）" },
  { key: "timtalk", label: "说话人 · 全片 45.7s（10 段流式 · deg2 SH）" },
  { key: "newjazz", label: "爵士舞 · 全片 30s（6 段流式 · deg2 SH）" },
  { key: "rocket", label: "火箭 HQ（源无 SH · 官方相机动画）" },
  { key: "real", label: "4DV 真实婚礼（降级·对照）" },
  { key: "strict", label: "真实·严格时间窗（降级·对照）" },
  { key: "proc", label: "程序化合成" },
];
const gsFixParam = new URLSearchParams(window.location.search).get("fix");
// 资产库动态转码的本地资产（/real4dgs → ONNX + sidecar）。下拉以 lib:<slug> 注册。
type LibAsset = {
  case: string;
  slug: string;
  onnx: string;
  duration: number;
  audio?: string;
  meta: { N?: number; sh?: { deg?: number; coeffs?: number } } | null;
};
// 朝向校准开关透传给内嵌引擎：/player?fix=none 即可看到引擎原样（倒立），
// fix=auto（默认）由引擎抵消 opencvCorrection 的 180° 翻转
const gsEmbedUrl = (model: string, lib?: LibAsset[]) => {
  const a = model.startsWith("lib:") ? lib?.find((x) => `lib:${x.slug}` === model) : undefined;
  if (a) {
    const q = new URLSearchParams({
      asset: `/engine/models/4DGS/masters/${a.onnx}`,
      duration: String(a.duration || 8),
      orbit: "0",
      name: a.case,
      count: `${a.meta?.N ?? "?"} 点 · 本地资产库 · deg${a.meta?.sh?.deg ?? "?"} SH`,
      embed: "1",
    });
    if (a.audio) q.set("audio", a.audio);
    if (gsFixParam) q.set("fix", gsFixParam);
    return `${ENGINE_HOME}?${q.toString()}`;
  }
  return `${ENGINE_HOME}?model=${model}&embed=1${gsFixParam ? `&fix=${gsFixParam}` : ""}`;
};
const gsStandaloneUrl = (model: string, lib?: LibAsset[]) => {
  const a = model.startsWith("lib:") ? lib?.find((x) => `lib:${x.slug}` === model) : undefined;
  if (a) {
    const q = new URLSearchParams({
      asset: `/engine/models/4DGS/masters/${a.onnx}`,
      duration: String(a.duration || 8),
      orbit: "0",
      name: a.case,
    });
    if (gsFixParam) q.set("fix", gsFixParam);
    return `${ENGINE_HOME}?${q.toString()}`;
  }
  return `${ENGINE_HOME}?model=${model}${gsFixParam ? `&fix=${gsFixParam}` : ""}`;
};
// 原厂播放器本地镜像（仅本机技术验证）：已注册为 Player 渲染源（dv-rocket / dv-wedding / gracia-fashion）

// P1-3 帧矩阵时间窗 LRU：只保留当前时刻 ± 窗口内的帧，避免 240 张 1280×720
// 同时解码占用 ~844MB 位图。5 个时刻 × 8 视角 = 40 张，上限 48 给循环/拖拽留余量。
const FRAME_WINDOW_BEFORE = 1;
const FRAME_WINDOW_AFTER = 3;
const FRAME_CACHE_MAX = 48;
const FRAME_PREFETCH_PER_TICK = 8;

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
    /** 视频矩阵模式必填；帧矩阵模式（v0.3 位姿契约）不带 video。 */
    video?: string;
    azimuth?: number;
    /** P1-4：COLMAP 真实方位角（度），严格递增，长度 === views。 */
    azimuth_deg?: number;
    elevation_deg?: number;
    synthetic?: boolean;
    pose?: Record<string, unknown> | null;
  }[];
  /** P1-4：逐帧 COLMAP 位姿文件（240 条），供将来真 6DoF 消费。 */
  cameras_file?: string | null;
  camera?: Record<string, unknown> | null;
  dataset?: Record<string, unknown> | null;
};

export default function Player() {
  const mountRef = useRef<HTMLDivElement>(null);
  // 统一播放规范：默认走自研 WebGPU 引擎（12 个真 4DGS 全覆盖）；其余源仍可手动切换。
  const [mode, setMode] = useState<RenderMode>(GS_ENABLED ? "gs" : "proc");
  const [playing, setPlaying] = useState(true);
  const [auto, setAuto] = useState(false);
  const [time, setTime] = useState(0);
  const [view, setView] = useState(0);
  const [duration, setDuration] = useState(10);
  const seekRef = useRef<number | null>(null);
  const viewSeekRef = useRef<number | null>(null);
  const gsFrameRef = useRef<HTMLIFrameElement>(null);
  const [gsModel, setGsModel] = useState<string>("hq");
  const [libAssets, setLibAssets] = useState<LibAsset[]>([]);
  // 资产库（/real4dgs）转码完成的本地资产并入下拉，避免"下载了却找不到入口"。
  useEffect(() => {
    fetch("/api/v1/real4dgs/cases")
      .then((r) => r.json())
      .then((d: { items?: Array<LibAsset & { onnx: string | null }> }) =>
        setLibAssets((d.items ?? []).filter((i) => i.onnx) as LibAsset[])
      )
      .catch(() => {});
  }, []);
  // 当前自研引擎资产的真实时长；rAF 闭包从 ref 取值，避免闭包过期
  const libDur = libAssets.find((a) => `lib:${a.slug}` === gsModel)?.duration;
  const gsLoopSec = libDur ?? GS_MODEL_DURATION[gsModel] ?? GS_LOOP;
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
  // P1-4：当前资产的真实方位角表（来自 manifest.view_details），null = 旧等间隔资产。
  // 用 ref 而不是 state：读数由 10Hz 的 setView 驱动重渲染即可，不额外触发 effect 重建。
  const viewAzimuthsRef = useRef<number[] | null>(null);
  const imgsRef = useRef<HTMLImageElement[][]>([]);
  // P1-3：URL 与 URL 对应的加载状态从 Image 对象里解耦，便于按需加载 / LRU 驱逐
  const frameUrlsRef = useRef<string[][]>([]);
  const frameLoadedRef = useRef<Set<string>>(new Set());
  const frameUsedRef = useRef<Map<string, number>>(new Map());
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
    // P1-5 可观测性：逐帧计数暴露给回归探针（verify/probe_p1_perf.cjs）。
    // __web4dDebug 只用于「改回旧写法必须变红」的阴性对照：三个开关分别复现
    // 每帧 setState / 每帧重传纹理 / 240 张全量预载，默认全关，不改变产品行为。
    const w = window as unknown as {
      __web4dStats?: Record<string, number>;
      __web4dDebug?: {
        forceUiEveryFrame?: boolean;
        forceRedrawEveryFrame?: boolean;
        forceFullPreload?: boolean;
        /** P1-4 阴性对照：忽略 manifest 位姿，回到旧的等间隔索引插值。 */
        forceUniformAzimuth?: boolean;
        /** P1-4 阴性对照：视角混合回到线性 alpha（双影暴露回到 0.25）。 */
        forceLinearViewWeight?: boolean;
      };
    };
    const dbg = w.__web4dDebug ?? (w.__web4dDebug = {});
    const stats: Record<string, number> = {
      frames: 0,
      uiCommits: 0,
      draws: 0,
      skips: 0,
      uploads: 0,
      imgRequests: 0,
      imgEvictions: 0,
      imgErrors: 0,
    };
    w.__web4dStats = stats;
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
    let lastTimeUiAt = 0;
    let lastViewUiAt = 0;
    let lastFrameDrawKey = ""; // 帧矩阵静止帧跳过：混合参数 + 就绪状态 + 缓冲尺寸唯一决定像素
    const UI_INTERVAL_MS = 100; // 10Hz UI 读数；渲染仍走 rAF，不受节流影响
    // P1-1：时间/视角读数统一走 10Hz 门，避免每帧 setState 触发整棵 React 树重渲染。
    // 旧写法在各分支裸调 setTime(timeSec)，60fps 时 ~60 commits/s；本实现 ~20/s（两个读数各 10Hz）。
    const publishUi = (now: number, t: number, v: number, force = false) => {
      if (dbg.forceUiEveryFrame || force || now - lastTimeUiAt >= UI_INTERVAL_MS) {
        lastTimeUiAt = now;
        setTime(t);
        stats.uiCommits++;
      }
      if (dbg.forceUiEveryFrame || force || now - lastViewUiAt >= UI_INTERVAL_MS) {
        lastViewUiAt = now;
        setView(v);
        stats.uiCommits++;
      }
    };
    // P1-3 时间窗 LRU：只让「当前时刻 -1 ~ +3」× 全部视角驻留内存（≤40 张），
    // 单帧最多补 8 个请求，避免瞬时 240 连发；超出上限时驱逐窗口外最久未用的帧。
    const ensureFrameWindow = (
      ti0: number,
      vi0: number,
      vi1: number,
      now: number
    ) => {
      const m = manifestRef.current;
      const urls = frameUrlsRef.current;
      const imgs = imgsRef.current;
      if (!m?.time_steps || !urls.length) return;
      const T = m.time_steps;
      // P1-4：16 视角资产若沿用固定 5 时刻窗口会一次要 80 张，被 48 上限反复驱逐。
      // 窗口时刻数按 views 动态取 floor(48/views)，保证「任意时刻驻留 ≤48」不破。
      const windowSteps = Math.max(2, Math.floor(FRAME_CACHE_MAX / Math.max(1, m.views)));
      const windowAfter = Math.min(
        FRAME_WINDOW_AFTER,
        Math.max(1, windowSteps - FRAME_WINDOW_BEFORE - 1)
      );
      const prefetch = Math.max(FRAME_PREFETCH_PER_TICK, m.views);
      const loaded = frameLoadedRef.current;
      const used = frameUsedRef.current;
      const wanted: string[] = [];
      for (let d = -FRAME_WINDOW_BEFORE; d <= windowAfter; d++) {
        const t = ((ti0 + d) % T + T) % T;
        for (let v = 0; v < m.views; v++) wanted.push(`${v}:${t}`);
      }
      const ti1 = (ti0 + 1) % T;
      const urgent = [
        `${vi0}:${ti0}`,
        `${vi0}:${ti1}`,
        `${vi1}:${ti0}`,
        `${vi1}:${ti1}`,
      ];
      const order = [...new Set([...urgent, ...wanted])];
      let started = 0;
      for (const key of order) {
        if (loaded.has(key) || started >= prefetch) continue;
        const [v, t] = key.split(":").map(Number);
        if (startFrameLoad(v, t, imgs, urls)) started++;
      }
      for (const key of urgent) used.set(key, now);
      if (!dbg.forceFullPreload && loaded.size > FRAME_CACHE_MAX) {
        const wantedSet = new Set(wanted);
        const evictable = [...loaded]
          .filter((key) => !wantedSet.has(key))
          .sort((a, b) => (used.get(a) ?? 0) - (used.get(b) ?? 0));
        for (const key of evictable) {
          if (loaded.size <= FRAME_CACHE_MAX) break;
          const [v, t] = key.split(":").map(Number);
          const old = imgs[v]?.[t];
          if (old) {
            old.onload = null;
            old.onerror = null;
            // 复用同一个 Image 对象：移除 src 使浏览器释放解码位图，
            // 再次命中时间窗时 startFrameLoad 会重新设回 URL。
            // 【不要 new Image()】否则低帧率下窗口持续换页会制造数百个游离对象与 GC 抖动。
            old.removeAttribute("src");
          }
          loaded.delete(key);
          used.delete(key);
          stats.imgEvictions++;
        }
      }
      stats.cachedFrames = loaded.size;
      stats.cachePeak = Math.max(stats.cachePeak ?? 0, loaded.size);
    };
    const videos: HTMLVideoElement[] = [];
    videosRef.current = videos;

    function setMode(m: RenderMode) {
      videos.forEach((v) => v.remove());
      videos.length = 0;
      viewAzimuthsRef.current = null;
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
        // P1-4 位姿接线：把 manifest.view_details 的 COLMAP 真实方位角交给视角轴。
        // 旧资产（v0.2，无 view_details）或显式阴性对照开关 → 回到等间隔索引插值。
        const details = manifest?.view_details;
        const azs =
          details && details.length === (manifest?.views ?? 0) && !dbg.forceUniformAzimuth
            ? details.map((d) => Number(d.azimuth_deg ?? d.azimuth))
            : null;
        viewAzimuthsRef.current =
          azs && azs.every((x) => Number.isFinite(x)) ? azs : null;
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
      // 以画布宽度为基准，窗口/侧栏宽度变化不再改变拖拽灵敏度
      viewT -= (d / (Math.max(1, mount.clientWidth) * 0.5)) * total * 0.15;
      if (viewT >= total) viewT -= total;
      if (viewT < 0) viewT += total;
    };
    const up = () => (dragging = false);
    const onDown = (e: MouseEvent) => down(e.clientX);
    const onMove = (e: MouseEvent) => move(e.clientX);
    const onTouchStart = (e: TouchEvent) => down(e.touches[0].clientX);
    const onTouchMove = (e: TouchEvent) => move(e.touches[0].clientX);
    // 起始事件只绑画布容器：侧栏/下拉/时间轴上拖动不再误转视角。
    // 移动与抬起仍挂 window（指针拖出画布要继续跟随），靠 dragging 标志约束。
    // 旧写法把 mousedown/touchstart 也挂 window，合成 window 事件可让画面变化 25%。
    mount.addEventListener("mousedown", onDown);
    mount.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", up);
    window.addEventListener("blur", up); // 窗口外松开指针时兜底，避免 dragging 卡死
    window.addEventListener("touchmove", onTouchMove, { passive: true });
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
      c.strokeStyle = "rgba(59,130,246,.25)";
      c.beginPath();
      c.arc(w / 2, h / 2, R * 0.208, 0, Math.PI * 2);
      c.stroke();
      const cx = w / 2 + Math.sin((vi / total) * Math.PI * 2) * R * 0.208;
      const cy = h / 2 + Math.sin(t * 2.2) * R * 0.097;
      const r = R * 0.132 + Math.sin(t * 3.1) * R * 0.019;
      const lx = cx + Math.cos((vi / total) * Math.PI * 2 + Math.PI) * r * 0.55;
      const rg = c.createRadialGradient(lx, cy - r * 0.55, R * 0.008, cx, cy, r);
      rg.addColorStop(0, "#fff");
      rg.addColorStop(0.4, "#3B82F6");
      rg.addColorStop(1, "#141432");
      c.fillStyle = rg;
      c.beginPath();
      c.arc(cx, cy, r, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = "#E5E7EB";
      // 零外链：Canvas 文字也用系统字体栈，断网下与页面字体保持一致
      c.font = `${Math.round(R * 0.031)}px "Segoe UI", "Microsoft YaHei", sans-serif`;
      c.fillText(`视角 ${Math.round((vi / total) * 360)}°`, R * 0.033, R * 0.058);
      c.fillText(`时间 ${t.toFixed(1)}s`, R * 0.033, R * 0.103);
    }

    let raf = 0;
    const animate = () => {
      raf = requestAnimationFrame(animate);
      stats.frames++;
      const now = performance.now();
      const dt = (now - last) / 1000;
      last = now;
      if (isVendorEmbed) return; // 原厂播放器内嵌：iframe 自带播放/拖拽控制，宿主不绘制也不接管
      let forceUi = false; // seek 必须立刻回写滑杆，不能被 10Hz 门延迟
      if (seekRef.current !== null) {
        timeSec = Math.max(0, seekRef.current);
        seekRef.current = null;
        forceUi = true;
        for (const video of videos) {
          if (Number.isFinite(video.duration) && video.duration > 0) {
            video.currentTime = Math.min(timeSec, video.duration);
          }
        }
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
        } else if (playingRef.current) {
          timeSec = (timeSec + dt) % Math.max(manifestRef.current.duration_sec, 1e-3);
        }
      } else if (effMode === "manifest" && manifestRef.current) {
        if (playingRef.current) timeSec = (timeSec + dt) % Math.max(manifestRef.current.duration_sec, 1e-3);
      } else if (effMode === "gs") {
        if (playingRef.current) timeSec = (timeSec + dt) % gsLoopRef.current;
      } else {
        if (playingRef.current) timeSec = (timeSec + dt) % PROC_LOOP;
      }
      if (autoRef.current && !dragging) {
        viewT += dt * total * 0.08;
        if (viewT >= total) viewT -= total;
      }
      let diff = viewT - viewC;
      if (diff > total / 2) diff -= total;
      if (diff < -total / 2) diff += total;
      // 帧率无关阻尼：k=8/s 时 60fps 单帧系数≈0.125（与旧 0.12 手感接近），
      // 但 10fps / 120fps 收敛到同一位置的墙钟时间一致。
      // 旧写法 viewC += diff*0.12 与 dt 无关，低帧率下手感慢约 6 倍。
      const smoothing = 1 - Math.exp(-8 * Math.min(dt, 0.1));
      viewC += diff * smoothing;
      const normalizedView = (((viewC % total) + total) % total) / total;
      // 时间/视角读数统一 10Hz（P1-1）；渲染本身仍每帧走 rAF。
      publishUi(now, timeSec, normalizedView, forceUi);

      // 4DGS 渲染源：主画布交给 iframe，宿主每帧把 (view,time) 下发给渲染器。
      // 本帧顶部已排好下一次 rAF，直接 return 即可跳过 Three.js 贴图的绘制。
      if (effMode === "gs") {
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
      // P1-4：优先按 COLMAP 真实方位角插值；旧资产 / 阴性对照开关回落等间隔索引。
      const azs = dbg.forceUniformAzimuth ? null : viewAzimuthsRef.current;
      const { vi0, vi1, alpha } = viewBlendByAzimuth(viewC, total, azs);
      let dirty = true; // P1-2：像素未变时跳过 drawImage / 纹理上传 / renderer.render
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
        // 真实 .4dv：视角轴(viewBlend) × 时间轴 双线性交叉淡入。
        // 【两段式，勿改回旧写法】旧写法在 clearRect 后连续 4 次
        // drawImage(globalAlpha=a00/a01/a10/a11)：Canvas source-over 是逐次累积，
        // 最终 α = 1-∏(1-wi)，均匀 0.25 时只有 0.683594 → 画面暗 30.8%、结果依赖绘制顺序。
        // 正确做法与下方 proc 路径一致：先在 offA/offB 各自做「不透明底 + ta」的时间混合，
        // 再把两张不透明缓冲按视角 alpha 交叉淡入。
        // 判据见 docs/功能与操控性能审计-v1.0.md §5.1 / verify/audit_blend_math.py。
        const m = manifestRef.current;
        const imgs = imgsRef.current;
        // P1-4：压缩两视角半透明共存的区间（不消除 45° 视差，但显著缩短双影可见时间）。
        // 必须同时进 drawKey，否则像素变了却被 P1-2 的脏帧判定跳过。
        const viewAlpha = dbg.forceLinearViewWeight
          ? alpha
          : sharpenViewAlpha(alpha);
        const timeSteps = m.time_steps ?? 1;
        const tF = (timeSec / Math.max(m.duration_sec, 1e-3)) * timeSteps;
        const ti0 = Math.floor(tF) % timeSteps;
        const ti1 = (ti0 + 1) % timeSteps;
        const ta = tF - Math.floor(tF);
        const at = (v: number, t: number) =>
          imgs[((v % m.views) + m.views) % m.views]?.[
            ((t % timeSteps) + timeSteps) % timeSteps
          ];
        const ready = (img: HTMLImageElement | undefined) =>
          !!img && img.complete && img.naturalWidth > 0;
        // P1-2：帧矩阵的最终像素只由 (视角索引/alpha, 时间索引/ta, 4 张图就绪位, 缓冲尺寸) 决定。
        // 暂停/静止时这些量不变 → 复用上一帧的 dyn canvas，跳过 4 次 drawImage 与一次纹理上传。
        // 图片异步加载完成会改变就绪位、resize 会改变尺寸，均自动触发重绘，不会留黑帧。
        // P1-3：按当前时间窗补请求 / 驱逐窗口外旧帧（首屏已在 loadGenerated 预热）
        ensureFrameWindow(ti0, vi0, vi1, now);
        // 懒加载下某个 (v,t) 可能尚未就绪：取同视角时间窗内最近的已就绪帧垫底，
        // 避免按需加载瞬时黑屏；回退帧本身进 drawKey，变化时会触发重绘。
        const findFallback = (v: number): HTMLImageElement | undefined => {
          for (let d = 0; d < timeSteps; d++) {
            for (const t of [
              ((ti0 - d) % timeSteps + timeSteps) % timeSteps,
              ((ti0 + d) % timeSteps + timeSteps) % timeSteps,
            ]) {
              const cand = at(v, t);
              if (ready(cand)) return cand;
            }
          }
          return undefined;
        };
        const quad = [at(vi0, ti0), at(vi0, ti1), at(vi1, ti0), at(vi1, ti1)];
        const fbA = findFallback(vi0);
        const fbB = findFallback(vi1);
        const drawKey = [
          DW,
          DH,
          vi0,
          vi1,
          viewAlpha.toFixed(4),
          ti0,
          ti1,
          ta.toFixed(4),
          quad.map((i) => (ready(i) ? "1" : "0")).join(""),
          fbA?.getAttribute("src") ?? "-",
          fbB?.getAttribute("src") ?? "-",
        ].join("|");
        if (drawKey === lastFrameDrawKey && !dbg.forceRedrawEveryFrame) {
          dirty = false;
        } else {
          lastFrameDrawKey = drawKey;
          const timeBlend = (c: CanvasRenderingContext2D, v: number, fb: HTMLImageElement | undefined) => {
            c.clearRect(0, 0, DW, DH);
            const i0 = at(v, ti0);
            const i1 = at(v, ti1);
            if (ready(i0)) blitCover(c, i0!, i0!.naturalWidth, i0!.naturalHeight, 1);
            else if (ready(i1)) blitCover(c, i1!, i1!.naturalWidth, i1!.naturalHeight, 1);
            else if (ready(fb)) blitCover(c, fb!, fb!.naturalWidth, fb!.naturalHeight, 1);
            // 已有不透明底，再按 ta 叠加即 (1-ta)*i0 + ta*i1
            if (ready(i0) && ready(i1) && ta > 0.001) {
              blitCover(c, i1!, i1!.naturalWidth, i1!.naturalHeight, ta);
            }
          };
          timeBlend(ctxA, vi0, fbA);
          timeBlend(ctxB, vi1, fbB);
          ctx.clearRect(0, 0, DW, DH);
          ctx.drawImage(offA, 0, 0);
          if (viewAlpha > 0.001) {
            ctx.globalAlpha = viewAlpha;
            ctx.drawImage(offB, 0, 0);
            ctx.globalAlpha = 1;
          }
        }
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
      if (dirty) {
        material.map = tex;
        tex.needsUpdate = true;
        stats.uploads++;
        stats.draws++;
        renderer.render(scene, camera);
      } else {
        stats.skips++;
      }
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
      mount.removeEventListener("mousedown", onDown);
      mount.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", up);
      window.removeEventListener("blur", up);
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
        // 懒加载后大量 Image 从未设过 src；对它们写 src="" 会误触发一次文档请求
        if (img.getAttribute("src")) img.src = "data:,";
      });
      imgsRef.current = [];
      frameLoadedRef.current.clear();
      frameUsedRef.current.clear();
    };
  }, []);

  // P1-3 懒加载统一入口：只有被时间窗命中的帧才会真正发起请求。
  // 计数写到 window.__web4dStats（effect 重建后自动指向当前周期），供回归探针读取。
  const startFrameLoad = (
    v: number,
    t: number,
    imgs: HTMLImageElement[][],
    urls: string[][]
  ) => {
    const key = `${v}:${t}`;
    if (frameLoadedRef.current.has(key)) return false;
    const img = imgs[v]?.[t];
    const url = urls[v]?.[t];
    if (!img || !url) return false;
    const st = (window as unknown as { __web4dStats?: Record<string, number> })
      .__web4dStats;
    img.onload = () => frameUsedRef.current.set(key, performance.now());
    img.onerror = () => {
      if (st) st.imgErrors = (st.imgErrors ?? 0) + 1;
      // P1-5 可见降级：断帧给一次提示，不静默黑屏；只 setState 一次，不回到每帧提交
      setLoadErr(
        (prev) => prev || `素材帧加载失败（视角 ${v} / 时刻 ${t}），已跳过该帧`
      );
    };
    img.src = url;
    frameLoadedRef.current.add(key);
    frameUsedRef.current.set(key, performance.now());
    if (st) st.imgRequests = (st.imgRequests ?? 0) + 1;
    return true;
  };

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
        if (img.getAttribute("src")) img.src = "data:,";
      });
      frameLoadedRef.current.clear();
      frameUsedRef.current.clear();
      frameUrlsRef.current = [];
      const imgs: HTMLImageElement[][] = [];
      if (!videoMode) {
        const timeSteps = m.time_steps!;
        const urls: string[][] = [];
        for (let v = 0; v < m.views; v++) {
          imgs[v] = [];
          urls[v] = [];
          for (let t = 0; t < timeSteps; t++) {
            const img = new Image();
            img.decoding = "async";
            // 【不要在这里设 src】旧写法一次性发 240 个请求 / 解码 ~844MB 位图。
            imgs[v][t] = img;
            urls[v][t] = base + m.index![v][t];
          }
        }
        frameUrlsRef.current = urls;
        const legacyFull = (
          window as unknown as {
            __web4dDebug?: { forceFullPreload?: boolean };
          }
        ).__web4dDebug?.forceFullPreload;
        if (legacyFull) {
          // 阴性对照开关：复现旧的 240 张一次性全预载，仅供 verify/probe_p1_perf.cjs
          for (let v = 0; v < m.views; v++)
            for (let t = 0; t < timeSteps; t++)
              startFrameLoad(v, t, imgs, urls);
        } else {
          // 首屏预热：t=0/1 的全部视角，保证第一帧就有实像；其余时间窗由 rAF 分帧补齐
          for (let t = 0; t < Math.min(2, timeSteps); t++)
            for (let v = 0; v < m.views; v++)
              startFrameLoad(v, t, imgs, urls);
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

  // 纯布局辅助：页签按钮短名显示、工具条组标签。不参与任何 state/effect/协议。
  const tabButton = (s: RenderSource) => (
    <button
      key={s.key}
      onClick={() =>
        s.action === "loadAsset" ? void loadGenerated() : setMode(s.key)
      }
      disabled={s.action === "loadAsset" && (!selAsset || loading)}
      className={`shrink-0 rounded-lg px-2.5 py-1.5 text-[12px] leading-none transition-colors disabled:opacity-40 ${
        activeMode === s.key
          ? "bg-primary/15 font-medium text-primary shadow-glow"
          : "text-mist-200 hover:bg-white/5 hover:text-mist-100"
      }`}
      title={s.title ?? s.label}
    >
      {TAB_SHORT[s.key] ?? s.label}
    </button>
  );
  const groupLabel = (text: string) => (
    <span className="shrink-0 select-none pr-0.5 text-[10px] uppercase tracking-wider text-mist-200/45">
      {text}
    </span>
  );

  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      {/* 渲染源页签：按「内部调试源 / 真实采集源」两组排布，中间竖线分隔；
          长名用 TAB_SHORT 缩写，完整说明保留在 title。 */}
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <div className="glass flex flex-wrap items-center gap-0.5 rounded-xl p-1">
          {RENDER_SOURCES.slice(0, 3).map(tabButton)}
          <span className="mx-1 h-4 w-px shrink-0 bg-white/15" aria-hidden />
          {RENDER_SOURCES.slice(3).map(tabButton)}
        </div>
        {GS_ENABLED && activeMode === "gs" && (
          <span
            className={`ml-auto flex items-center gap-1.5 text-[11px] ${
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

      {/* 工具条：素材源 / 引擎 / 播放 三组，每组带淡色标签；统一 h-8，
          窄屏整体换行也不挤压画面。分组只是视觉容器，不改变任何交互。 */}
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {/* 素材源组常驻：「加载生成素材」页签的 disabled 依赖 selAsset，隐藏会导致该页签永远不可点 */}
        <div className="flex min-w-0 items-center gap-1.5 rounded-xl border border-white/[0.06] bg-white/[0.025] px-2 py-1">
          {groupLabel("素材源")}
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

        </div>

        {/* 引擎组：仅自研 4DGS 引擎模式出现，资产切换/复位/独立窗口集中一处 */}
        {GS_ENABLED && activeMode === "gs" && (
          <div className="flex min-w-0 items-center gap-1.5 rounded-xl border border-primary/25 bg-primary/[0.04] px-2 py-1">
            {groupLabel("引擎")}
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
              {libAssets.length > 0 && (
                <optgroup label="本地资产库（下载并转码）">
                  {libAssets.map((a) => (
                    <option key={`lib:${a.slug}`} value={`lib:${a.slug}`}>
                      {`${a.case} · ${a.meta?.N?.toLocaleString?.() ?? "?"} 点 · ${a.meta?.sh ? `deg${a.meta.sh.deg} SH` : "DC（源无高阶 SH）"} · ${a.duration ? a.duration.toFixed(1) : "?"}s`}
                    </option>
                  ))}
                </optgroup>
              )}
            </Select>
            <button
              onClick={() => postToGs({ type: "resetView" })}
              className="h-8 shrink-0 rounded-lg border border-white/10 px-2.5 text-xs text-mist-200 transition-colors hover:bg-white/5 hover:text-mist-100"
              title="把 4DGS 相机复位"
            >
              重置视角
            </button>
            {/* 独立窗口：兜底入口，归位到引擎组，避免常驻占满整行 */}
            <a
              href={gsStandaloneUrl(gsModel, libAssets)}
              target="_blank"
              rel="noreferrer"
              className="flex h-8 shrink-0 items-center rounded-lg border border-primary/40 px-2.5 text-xs text-primary transition-colors hover:bg-primary/10"
              title="在独立窗口打开当前 4DGS 资产"
            >
              独立窗口 ↗
            </a>
          </div>
        )}

        {/* 播放控制组：原厂播放器内嵌时自带控制，此处隐藏（与底部控制条一致） */}
        {!isVendorEmbed && (
        <div className="flex items-center gap-1.5 rounded-xl border border-white/[0.06] bg-white/[0.025] px-2 py-1">
          {groupLabel("播放")}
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
        )}
        {loadErr && <span className="ml-auto text-[11px] text-red-400">{loadErr}</span>}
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
              src={gsEmbedUrl(gsModel, libAssets)}
              title="4DGS 高斯渲染源"
              allow="autoplay; fullscreen"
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
            {/* 视角轴对所有内部渲染源开放（原仅 gs）。
                aria-label 保留旧值，让既有 E2E 探针的「缺失」判据可直接翻绿做阴性对照。 */}
            <>
              <span
                className="shrink-0 text-[11px] tabular-nums text-mist-200"
                title={
                  viewAzimuthsRef.current
                    ? "P1-4 位姿已接：视角轴按 manifest.view_details 的 COLMAP 真实方位角插值"
                    : "视角轴按等间隔索引插值（旧 v0.2 资产）"
                }
              >
                视角 {Math.round(azimuthAt(view, viewAzimuthsRef.current))}°
                {viewAzimuthsRef.current ? " · 位姿" : ""}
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
                title="视角轴（0–360°）：帧矩阵 / 视频矩阵 / 程序化 / 自研引擎均可精确控制"
              />
            </>
          </div>
        )}
      </div>
    </div>
  );
}
