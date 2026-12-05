import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import { Link } from "react-router-dom";
import {
  AlertCircle,
  CheckCircle2,
  FileStack,
  FolderOpen,
  Loader2,
  Plus,
  Trash2,
  UploadCloud,
} from "lucide-react";
import { api } from "@/api/client";

type ActionGroup = { id: string; name: string; files: File[]; duration: number; staticFps: number | null };
type ActionCheck = { n: number | null; counts: number[]; loading: boolean; mismatch: boolean; error?: string };

const isPly = (f: File) => f.name.toLowerCase().endsWith(".ply");
const seqFps = (name: string) => {
  const m = name.match(/_([0-9]+(?:\.[0-9]+)?)fps$/i);
  return m ? Number(m[1]) : null;
};
const fmtSize = (n: number) => (n > 1 << 30 ? `${(n / 1073741824).toFixed(2)} GB` : `${(n / 1048576).toFixed(1)} MB`);
const natural = (a: File, b: File) => {
  const na = Number((a.name.match(/\d+/g) || []).pop() || 0);
  const nb = Number((b.name.match(/\d+/g) || []).pop() || 0);
  return na - nb || a.name.localeCompare(b.name);
};
/** 从动作文件夹名生成可编辑的作品名：RobotExpressive-S07_Dance_12fps → RobotExpressive S07 Dance */
const prettyTitle = (name: string) =>
  name.replace(/_([0-9]+(?:\.[0-9]+)?)fps$/i, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim() || name;

/** Mode C 标准：1s=13 帧（默认），2s=25 帧（例外）。 */
const staticFrameHint = (n: number) => {
  if (n === 13) return "标准 1s 动作 · 13 帧";
  if (n === 25) return "2s 动作 · 25 帧（仅在 1s 不够时使用）";
  if (n < 13) return `样片 ${n} 帧 · 标准动作 1s=13 帧`;
  if (n < 25) return `${n} 帧 · 标准为 13（1s）或 25（2s）`;
  return `${n} 帧 · 超过 2s 标准，预载会明显变慢`;
};

export default function Submit4D() {
  const dirRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const posterRef = useRef<HTMLInputElement>(null);
  const previewRefs = useRef<Record<string, HTMLIFrameElement | null>>({});
  const pollRef = useRef<number | null>(null);
  const [actions, setActions] = useState<ActionGroup[]>([]);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [fps, setFps] = useState(24);
  const [allowFew, setAllowFew] = useState(false);
  const [license, setLicense] = useState(false);
  const [poster, setPoster] = useState<File | null>(null);
  const [posterUrl, setPosterUrl] = useState("");
  const [phase, setPhase] = useState<"edit" | "uploading" | "building" | "done" | "error">("edit");
  const [uploadPct, setUploadPct] = useState(0);
  const [job, setJob] = useState<any>(null);
  const [error, setError] = useState("");
  type Pose = { rot: [number, number, number]; pos: [number, number, number]; scale: number };
  const [poses, setPoses] = useState<Record<string, Pose>>({});
  const [published, setPublished] = useState<Record<string, boolean>>({});
  const [pubBusy, setPubBusy] = useState("");
  const [checks, setChecks] = useState<Record<string, ActionCheck>>({});

  async function inspectAction(id: string, files: File[]) {
    setChecks((prev) => ({ ...prev, [id]: { n: null, counts: [], loading: true, mismatch: false } }));
    const counts: number[] = [];
    let is4dvPrivate = false;
    for (const f of files) {
      try {
        const head = await f.slice(0, 16384).text();
        // 4DV 私有 .c.ply: element chunk + packed motion/time；不是标准逐帧 3DGS。
        if (/element\s+chunk\s+\d+/i.test(head) && /min_motion|packed_/i.test(head)) {
          is4dvPrivate = true;
        }
        const m = head.match(/element\s+vertex\s+(\d+)/i);
        counts.push(m ? Number(m[1]) : -1);
      } catch {
        counts.push(-1);
      }
    }
    const n = counts.find((x) => x > 0) ?? null;
    const mismatch = counts.some((x) => x <= 0 || x !== counts[0]);
    setChecks((prev) => ({ ...prev, [id]: {
      n, counts, loading: false, mismatch,
      error: is4dvPrivate
        ? "检测到 4DV 私有 .c.ply；当前 /submit 只收标准逐帧 3DGS PLY，请让训练方导出 time_*.ply"
        : n ? undefined : "无法读取 PLY 头",
    } }));
  }

  useEffect(() => {
    const el = dirRef.current;
    if (el) {
      el.setAttribute("webkitdirectory", "");
      el.setAttribute("directory", "");
    }
    return () => { if (pollRef.current) window.clearInterval(pollRef.current); };
  }, []);

  useEffect(() => {
    if (!poster) { setPosterUrl(""); return; }
    const u = URL.createObjectURL(poster);
    setPosterUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [poster]);

  // 选中文件后立刻读 PLY 头，提前暴露“点数不一致”，不要等上传完才被后端拒绝。
  useEffect(() => {
    for (const a of actions) {
      const c = checks[a.id];
      if (!c || c.counts.length !== a.files.length) void inspectAction(a.id, a.files);
    }
    // inspectAction 只依赖文件内容；actions 变化时重新校验新增/变化的动作
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actions]);

  // 刷新/重进页面：把后端 index 里的未发布草稿放回预览区，避免“关了页面就丢”。
  useEffect(() => {
    let alive = true;
    api.listSubmissions().then((r) => {
      if (!alive) return;
      const drafts = (r.data.items || []).filter((x: any) => !x.published);
      if (drafts.length) {
        setJob({ title: "历史草稿（待确认上墙）", status: "succeeded", progress: 1, actions: [], results: drafts });
      }
    }).catch(() => { /* 无草稿/后端未开 */ });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!job?.results?.length) return;
    setPoses((prev) => {
      const next = { ...prev };
      for (const it of job.results) {
        if (next[it.id]) continue;
        next[it.id] = {
          rot: (it.rotation || [0, 0, 0]) as [number, number, number],
          pos: (it.position || [0, 0, 0]) as [number, number, number],
          scale: it.scale ?? 1,
        };
      }
      return next;
    });
  }, [job?.results]);

  function previewUrl(it: any): string {
    const pose = poses[it.id] || { rot: [0, 0, 0], pos: [0, 0, 0], scale: 1 };
    const bbox = Array.isArray(it.bbox) && it.bbox.length === 2 ? it.bbox.flat().join(",") : "";
    if (it.mode === "static-3dgs-sequence" && it.sequence_rel) {
      const qs = new URLSearchParams({
        frames: `/engine/models/${it.sequence_rel}`,
        duration: String(it.duration || 4),
        name: it.title || "preview",
        orbit: "0", embed: "1", selfplay: "1", fit: "1",
      });
      return `/engine/?${qs.toString()}`;
    }
    const q = new URLSearchParams({
      asset: `/engine/models/${it.asset_rel}`,
      motion: `/engine/models/${it.motion_rel}`,
      duration: String(it.duration || 4),
      name: it.title || "preview",
      orbit: "0", embed: "1", fit: "1",
      rot: pose.rot.join(","), pos: pose.pos.join(","), scale: String(pose.scale),
    });
    if (bbox) q.set("bbox", bbox);
    return `/engine/?${q.toString()}`;
  }

  async function publishItem(it: any) {
    const pose = poses[it.id] || { rot: [0, 0, 0], pos: [0, 0, 0], scale: 1 };
    let camera: number[] | undefined;
    try {
      const win = previewRefs.current[it.id]?.contentWindow as any;
      if (win?.__web4dReady) {
        const st = win.__web4dCameraState?.();
        if (st?.position?.length === 3 && st?.center?.length === 3) {
          const d = Math.hypot(
            st.position[0] - st.center[0],
            st.position[1] - st.center[1],
            st.position[2] - st.center[2],
          );
          // 预览未完成投影初始化时可能给出非法距离，宁可不存也不要存坏镜头
          if (Number.isFinite(d) && d > 1e-3 && d < 1e4) camera = [...st.position, ...st.center];
        }
      }
    } catch { /* 跨域/预览未就绪：退回自动取景 */ }
    setPubBusy(it.id); setError("");
    try {
      await api.publishSubmission(it.id, { rotation: pose.rot, position: pose.pos, scale: pose.scale, camera });
      setPublished((p) => ({ ...p, [it.id]: true }));
    } catch (e: any) {
      setError(e?.response?.data?.detail || e.message || "发布失败");
    } finally {
      setPubBusy("");
    }
  }

  const totalFiles = actions.reduce((n, a) => n + a.files.length, 0);
  const totalBytes = actions.reduce((n, a) => n + a.files.reduce((s, f) => s + f.size, 0), 0);

  const staticMode = actions.length > 0 && actions.every((a) => a.staticFps !== null);
  const effectiveFps = staticMode ? (actions[0].staticFps ?? fps) : fps;
  const staticFpsSet = new Set(actions.map((a) => a.staticFps).filter((v): v is number => v !== null));

  useEffect(() => {
    if (staticMode && effectiveFps !== fps) setFps(effectiveFps);
  }, [staticMode, effectiveFps, fps]);

  function addGroups(groups: { name: string; files: File[] }[]) {
    // 选完文件夹自动带出可编辑的作品名；只填空值，不覆盖用户已输入
    if (!title.trim()) {
      const first = groups.find((g) => g.files.length && !/^动作/.test(g.name));
      if (first) setTitle(prettyTitle(first.name));
    }
    setActions((prev) => {
      const names = new Set(prev.map((a) => a.name));
      return [
        ...prev,
        ...groups
          .filter((g) => g.files.length)
          .map((g) => {
            let name = g.name || `动作 ${prev.length + 1}`;
            const staticFps = seqFps(g.name);
            let i = 2;
            while (names.has(name)) name = `${g.name || "动作"}-${i++}`;
            names.add(name);
            const files = [...g.files].sort(natural);
            const gFps = staticFps ?? fps;
            const rawDur = (files.length - 1) / Math.max(1, gFps);
            // Mode C 时长严格 = (N-1)/fps；canonical 保留 0.5s 下限避免误传极短动作
            const duration = staticFps !== null
              ? Math.max(0.05, +rawDur.toFixed(3))
              : Math.max(0.5, +rawDur.toFixed(2));
            return { id: `${Date.now()}-${Math.random()}`, name, files, duration, staticFps };
          }),
      ];
    });
  }

  function onDir(e: ChangeEvent<HTMLInputElement>) {
    const list = Array.from(e.target.files || []).filter(isPly);
    const map = new Map<string, File[]>();
    for (const f of list) {
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || "";
      const parts = rel.split("/").filter(Boolean);
      // 选动作文件夹时按自身名；选作品根目录时按一级动作子文件夹拆分，避免多个动作被合并。
      const root = parts.length > 2 ? parts[1] : (parts[0] || f.name.replace(/\.ply$/i, ""));
      if (!map.has(root)) map.set(root, []);
      map.get(root)!.push(f);
    }
    addGroups([...map].map(([name, files]) => ({ name, files })));
    e.target.value = "";
  }

  function onFiles(e: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files || []).filter(isPly);
    addGroups([{ name: `动作 ${actions.length + 1}`, files }]);
    e.target.value = "";
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    const files = Array.from(e.dataTransfer.files || []).filter(isPly);
    addGroups([{ name: `动作 ${actions.length + 1}`, files }]);
  }

  const valid = useMemo(() => {
    if (!title.trim()) return "请填写作品名称";
    if (!license) return "请确认拥有素材授权";
    if (!actions.length) return "请至少添加一个动作";
    if (staticMode && staticFpsSet.size > 1) return "所有逐帧序列动作必须使用同一 FPS（供应商规范为 12fps）";
    for (const a of actions) {
      if (a.files.length < 2) return `动作「${a.name}」至少需要 2 帧`;
      const c = checks[a.id];
      if (staticMode) {
        if (c?.error) return `动作「${a.name}」${c.error}`;
        if (!(a.duration > 0)) return `动作「${a.name}」时长必须 >0`;
        continue;
      }
      if (c?.loading) return `动作「${a.name}」正在校验 PLY 点数…`;
      if (c?.error) return `动作「${a.name}」${c.error}`;
      if (c?.mismatch) return `动作「${a.name}」帧点数不一致：${[...new Set(c.counts)].slice(0, 3).join(" / ")}…；同一动作所有帧必须点数相同`;
      if (a.files.length < 12 && !allowFew) return `动作「${a.name}」只有 ${a.files.length} 帧；建议补到 12 帧以上，或勾选“允许少帧（仅测试）”`;
      if (!(a.duration > 0)) return `动作「${a.name}」时长必须 >0`;
    }
    return "";
  }, [title, license, actions, allowFew, checks, staticMode]);

  async function submit() {
    if (valid) { setError(valid); return; }
    setError("");
    setPhase("uploading");
    setUploadPct(0);
    const form = new FormData();
    const specs: any[] = [];
    let offset = 0;
    for (const a of actions) {
      const idx = a.files.map((_, i) => offset + i);
      for (const f of a.files) form.append("files", f);
      specs.push({ name: a.name, duration: a.duration, frame_indexes: idx });
      offset += a.files.length;
    }
    form.append("config", JSON.stringify({
      title: title.trim(), description, mode: staticMode ? "static-3dgs-sequence" : "canonical",
      fps: effectiveFps, license_ok: license, allow_few_frames: staticMode || allowFew, actions: specs,
    }));
    if (poster) form.append("poster", poster);
    try {
      const res = await api.submit4D(form, (e) => setUploadPct(e.total ? Math.round((e.loaded / e.total) * 100) : 0));
      const id = res.data.id;
      setPhase("building");
      setJob(res.data);
      if (pollRef.current) window.clearInterval(pollRef.current);
      pollRef.current = window.setInterval(async () => {
        try {
          const r = await api.getSubmission(id);
          setJob(r.data);
          if (["succeeded", "failed", "partial"].includes(r.data.status)) {
            window.clearInterval(pollRef.current!);
            pollRef.current = null;
            setPhase(r.data.status === "failed" ? "error" : "done");
          }
        } catch (err: any) {
          setError(err?.response?.data?.detail || err.message || "查询任务失败");
        }
      }, 1500);
    } catch (err: any) {
      setPhase("error");
      setError(err?.response?.data?.detail || err.message || "提交失败");
    }
  }

  const inputCls = "w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-white outline-none placeholder:text-white/30 focus:border-violet-400/60";
  const busy = phase === "uploading" || phase === "building";
  const backToEdit = () => {
    if (busy) return;
    if (pollRef.current) { window.clearInterval(pollRef.current); pollRef.current = null; }
    setJob(null);
    setPhase("edit");
    setError("");
    setUploadPct(0);
  };
  const shortActions = actions.filter((a) => a.files.length < 12);
  const allPublished = !!job?.results?.length && job.results.every((it: any) => published[it.id]);
  const stepItems = [
    { n: "1", label: "添加动作", desc: "动作文件夹或作品根目录", done: actions.length > 0 },
    { n: "2", label: "填写作品信息", desc: "名称、FPS、授权", done: !!title.trim() && license },
    { n: "3", label: "构建、预览、上墙", desc: "确认朝向后才公开", done: !!allPublished },
  ];
  const currentStep = !actions.length ? 0 : (!title.trim() || !license ? 1 : 2);

  return (
    <div className="h-full overflow-y-auto px-6 py-5 text-white scrollbar-hide">
      <div className="mx-auto max-w-6xl">
        <div className="mb-5 flex items-end justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold tracking-wide">4D 资产提交</h1>
            <p className="mt-1 max-w-3xl text-xs leading-5 text-white/50">
              一个动作 = 一个文件夹的逐帧 PLY。上传后先构建为草稿，预览并确认朝向，再上作品墙。
            </p>
          </div>
          <Link to="/wall" className="rounded-lg border border-white/10 px-3 py-2 text-xs text-white/70 hover:bg-white/5">返回作品墙</Link>
        </div>

        <div className="mb-4 grid gap-2 sm:grid-cols-3">
          {stepItems.map((s, i) => {
            const done = s.done;
            const current = !done && i === currentStep;
            return (
              <div key={s.n} className={`flex items-center gap-2 rounded-xl border px-3 py-2 ${done ? "border-emerald-400/20 bg-emerald-400/[0.06]" : current ? "border-violet-400/40 bg-violet-400/[0.08]" : "border-white/10 bg-white/[0.02]"}`}>
                <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-[11px] ${done ? "border-emerald-400/40 text-emerald-300" : current ? "border-violet-400 text-violet-200" : "border-white/15 text-white/40"}`}>
                  {done ? <CheckCircle2 className="h-3.5 w-3.5" /> : s.n}
                </span>
                <div className="min-w-0">
                  <div className={`text-xs font-medium ${done ? "text-emerald-200" : current ? "text-white" : "text-white/55"}`}>{s.label}</div>
                  <div className="truncate text-[10px] text-white/35">{s.desc}</div>
                </div>
              </div>
            );
          })}
        </div>

        {!job && (
        <div className="grid gap-4 lg:grid-cols-[1.55fr_1fr]">
          <div className="space-y-3">
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={onDrop}
              className="glass rounded-2xl border border-dashed border-white/15 p-5 text-center"
            >
              <UploadCloud className="mx-auto mb-2 h-8 w-8 text-violet-300/80" />
              <div className="text-base font-medium">先选一个动作文件夹</div>
              <div className="mx-auto mt-1 max-w-xl text-xs leading-5 text-white/50">
                一个动作一个文件夹，只放该动作的全部帧（<span className="text-violet-200">time_00000.ply …</span>）。
                也可以直接选作品根目录，页面会按一级子文件夹拆成多个动作。
              </div>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <button disabled={busy} onClick={() => dirRef.current?.click()} className="inline-flex items-center gap-2 rounded-lg bg-violet-500 px-4 py-2.5 text-xs font-medium text-white hover:bg-violet-400 disabled:opacity-40">
                  <FolderOpen className="h-4 w-4" /> 选择文件夹
                  <span className="rounded bg-white/15 px-1.5 py-0.5 text-[10px] font-normal text-violet-50">推荐</span>
                </button>
                <button disabled={busy} onClick={() => fileRef.current?.click()} className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs text-white/70 hover:bg-white/10 disabled:opacity-40">
                  <FileStack className="h-3.5 w-3.5" /> 选择 PLY 文件（临时测试）
                </button>
              </div>
              <div className="mt-3 text-[10px] text-white/30">供应商交付：选模型根目录或单个 *_12fps 动作文件夹，页面自动按动作拆分；标准动作为 1s/13 帧（或 2s/25 帧），点数允许不同。</div>
              <input ref={dirRef} type="file" multiple accept=".ply" className="hidden" onChange={onDir} />
              <input ref={fileRef} type="file" multiple accept=".ply" className="hidden" onChange={onFiles} />
            </div>

            <div className="flex items-center justify-between px-1">
              <div className="text-xs font-medium text-white/70">已添加 <span className="text-violet-200">{actions.length}</span> 个动作</div>
              <div className="text-[10px] text-white/35">每个动作会单独成为作品墙卡片</div>
            </div>

            {actions.map((a) => {
              const check = checks[a.id];
              const short = a.files.length < 12;
              const rawAuto = (a.files.length - 1) / Math.max(1, fps);
              const autoDuration = a.staticFps !== null
                ? Math.max(0.05, +rawAuto.toFixed(3))
                : Math.max(0.5, +rawAuto.toFixed(2));
              return (
                <div key={a.id} className={`glass rounded-xl border p-3 ${short || check?.mismatch ? "border-amber-400/25" : "border-white/10"}`}>
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <label className="mb-1 block text-[10px] text-white/40">动作名称</label>
                      <input
                        className={`${inputCls} !w-full !py-1.5`}
                        value={a.name}
                        disabled={busy}
                        onChange={(e) => setActions((prev) => prev.map((x) => x.id === a.id ? { ...x, name: e.target.value } : x))}
                      />
                    </div>
                    <div className="pt-4 text-right">
                      <div className={`text-sm font-semibold ${short ? "text-amber-300" : "text-emerald-300"}`}>{a.files.length} 帧</div>
                      <div className="text-[10px] text-white/35">{fmtSize(a.files.reduce((s, f) => s + f.size, 0))}</div>
                    </div>
                    <button disabled={busy} onClick={() => setActions((prev) => prev.filter((x) => x.id !== a.id))} className="rounded p-1 pt-4 text-white/35 hover:bg-red-500/10 hover:text-red-300" title="删除这个动作">
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>

                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-white/40">
                    <span className="min-w-0 max-w-[55%] truncate" title={`${a.files[0]?.name} → ${a.files[a.files.length - 1]?.name}`}>
                      {a.files[0]?.name} → {a.files[a.files.length - 1]?.name}
                    </span>
                    <span>{a.staticFps !== null
                      ? staticFrameHint(a.files.length)
                      : (short ? `建议 ≥12 帧（当前 ${a.files.length}/12）` : "帧数达标")}</span>
                  </div>

                  <div className="mt-2 flex flex-wrap items-center gap-2 text-[10px]">
                    {check?.loading && <span className="text-white/40">正在校验 PLY 头…</span>}
                    {!check?.loading && check?.error && <span className="text-red-300">{check.error}</span>}
                    {!check?.loading && check?.mismatch && (
                      a.staticFps !== null
                        ? <span className="inline-flex items-center gap-1 rounded bg-emerald-500/10 px-2 py-1 text-emerald-200"><CheckCircle2 className="h-3 w-3" /> 逐帧静态序列：允许点数不同</span>
                        : <span className="inline-flex items-center gap-1 rounded bg-red-500/10 px-2 py-1 text-red-200"><AlertCircle className="h-3 w-3" /> 点数不一致：{[...new Set(check.counts)].slice(0, 3).map((n) => n.toLocaleString()).join(" / ")}…</span>
                    )}
                    {!check?.loading && !check?.error && !check?.mismatch && check?.n && (
                      <span className="inline-flex items-center gap-1 rounded bg-emerald-500/10 px-2 py-1 text-emerald-200">
                        <CheckCircle2 className="h-3 w-3" /> 点数一致 · {check.n.toLocaleString()}
                      </span>
                    )}
                  </div>

                  {short && (
                    <div className="mt-2 flex items-start gap-1.5 rounded-lg border border-amber-400/15 bg-amber-400/[0.06] px-2.5 py-2 text-[10px] leading-4 text-amber-100/85">
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      {a.staticFps !== null
                        ? <span>标准动作为 1s / 13 帧（或 2s / 25 帧）；当前 {a.files.length} 帧可先预览，正式交付请按标准补齐。</span>
                        : <span>当前只有 {a.files.length} 帧，σT 不可辨识。请补到 12 帧以上；仅测试可勾选右侧“允许少帧”。</span>}
                    </div>
                  )}
                  {a.staticFps !== null && a.files.length > 25 && (
                    <div className="mt-2 flex items-start gap-1.5 rounded-lg border border-amber-400/15 bg-amber-400/[0.06] px-2.5 py-2 text-[10px] leading-4 text-amber-100/85">
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>超过 2s / 25 帧标准：可上传，但 4D 预载会变慢；如非必须，请压到 13 或 25 帧。</span>
                    </div>
                  )}

                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <label className="text-[10px] text-white/45">时长</label>
                    <input
                      type="number" min={a.staticFps !== null ? 0.05 : 0.5}
                      step={a.staticFps !== null ? 0.001 : 0.1}
                      value={a.duration} disabled={busy}
                      onChange={(e) => setActions((prev) => prev.map((x) => x.id === a.id ? { ...x, duration: Number(e.target.value) } : x))}
                      className={`${inputCls} !w-24 !py-1`}
                    />
                    <span className="text-[10px] text-white/40">秒</span>
                    <span className="text-[10px] text-white/30">按 {fps} FPS 建议 {autoDuration}s</span>
                  </div>
                </div>
              );
            })}
            {actions.length > 0 && (
              <button disabled={busy} onClick={() => dirRef.current?.click()} className="inline-flex items-center gap-1.5 rounded-lg border border-violet-400/25 bg-violet-400/[0.06] px-3 py-2 text-xs text-violet-200 hover:bg-violet-400/10 disabled:opacity-40">
                <Plus className="h-3.5 w-3.5" /> 添加下一个动作文件夹
              </button>
            )}
          </div>

          <div className="glass space-y-3 rounded-2xl p-4">
            <div className="text-sm font-medium">作品信息</div>
            <div>
              <label className="mb-1 block text-[11px] text-white/55">作品名称 <span className="text-amber-300">*</span></label>
              <input className={inputCls} value={title} disabled={busy} placeholder="例如：舞者 · 三个动作" onChange={(e) => setTitle(e.target.value)} />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-white/55">简介（可选）</label>
              <textarea className={`${inputCls} h-20 resize-none`} value={description} disabled={busy} placeholder="来源、动作内容、授权说明…" onChange={(e) => setDescription(e.target.value)} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-[11px] text-white/55">交付有效 FPS <span className="text-white/30">（帧数−1/时长）</span></label>
                <input type="number" min={1} max={120} step={0.001} className={inputCls} value={fps} disabled={busy} onChange={(e) => setFps(Number(e.target.value))} />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-white/55">总帧数 / 总体积</label>
                <div className="rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-sm text-white/60">{totalFiles} 帧 · {fmtSize(totalBytes)}</div>
              </div>
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-white/55">开场海报（可选，png/jpg/webp）</label>
              <div className="flex items-center gap-3">
                <button disabled={busy} onClick={() => posterRef.current?.click()} className="rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs hover:bg-white/10 disabled:opacity-40">选择海报</button>
                {poster && <span className="truncate text-[11px] text-white/50">{poster.name}</span>}
                {poster && <button onClick={() => setPoster(null)} className="text-[11px] text-white/40 hover:text-red-300">移除</button>}
              </div>
              <input ref={posterRef} type="file" accept=".png,.jpg,.jpeg,.webp" className="hidden" onChange={(e) => setPoster(e.target.files?.[0] || null)} />
              {posterUrl && <img src={posterUrl} alt="poster" className="mt-2 h-24 w-full rounded-lg object-cover opacity-80" />}
            </div>

            {!staticMode && !!shortActions.length && (
              <label className="flex items-start gap-2 rounded-lg border border-amber-400/20 bg-amber-400/[0.06] p-2.5 text-[11px] leading-5 text-amber-100/80">
                <input type="checkbox" checked={allowFew} disabled={busy} onChange={(e) => setAllowFew(e.target.checked)} className="mt-0.5" />
                <span>仅测试：允许少于 12 帧（σT 不可辨识，动作时间窗可能不准）。正式交付请补足帧数。</span>
              </label>
            )}
            <label className="flex items-start gap-2 text-[11px] leading-5 text-white/55">
              <input type="checkbox" checked={license} disabled={busy} onChange={(e) => setLicense(e.target.checked)} className="mt-0.5" />
              我确认拥有这些 PLY 帧的著作权/肖像权/授权，允许在本机展示 <span className="text-amber-300">*</span>
            </label>

            {error && <div className="flex gap-2 rounded-lg border border-red-400/20 bg-red-500/10 p-2 text-[11px] leading-4 text-red-200"><AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{error}</div>}

            <div className={`rounded-lg border px-2.5 py-2 text-[11px] leading-4 ${valid ? "border-amber-400/20 bg-amber-400/[0.06] text-amber-100/80" : "border-emerald-400/20 bg-emerald-400/[0.06] text-emerald-100/80"}`}>
              {valid ? <span className="flex items-start gap-1.5"><AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{valid}</span> : <span className="flex items-center gap-1.5"><CheckCircle2 className="h-3.5 w-3.5" />信息完整，可以开始构建</span>}
            </div>

            <button
              disabled={busy || !!valid}
              onClick={submit}
              className={`inline-flex w-full items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-40 ${valid ? "bg-white/10" : "bg-violet-500 hover:bg-violet-400"}`}
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <UploadCloud className="h-4 w-4" />}
              {busy ? (phase === "uploading" ? `上传中 ${uploadPct}%` : "构建中…") : "提交并开始构建"}
            </button>
            {valid && <div className="text-center text-[10px] text-white/35">还差：{valid}；补齐后按钮自动可用</div>}
          </div>
        </div>
        )}

        {job && (
          <div className="mb-3 flex items-end justify-between gap-3">
            <div>
              <div className="text-base font-medium">第 3 步 · 构建与上墙</div>
              <div className="mt-1 text-[11px] text-white/45">
                构建完成后先预览、校正朝向，再确认上墙；当前镜头会保存为海报和开场取景。
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {allPublished && <Link to="/wall" className="rounded-lg bg-emerald-500/15 px-3 py-2 text-xs text-emerald-200 hover:bg-emerald-500/25">查看作品墙</Link>}
              <button onClick={backToEdit} disabled={busy} className="rounded-lg border border-white/10 px-3 py-2 text-xs text-white/70 hover:bg-white/5 disabled:opacity-40">← 返回修改</button>
            </div>
          </div>
        )}

        {job && (
          <div className="glass rounded-2xl p-4">
            <div className="mb-2 flex items-center justify-between">
              <div className="text-sm font-medium">构建任务 · {job.title}</div>
              <div className="text-[11px] text-white/45">{job.status} · {Math.round((job.progress || 0) * 100)}%</div>
            </div>
            <div className="h-1.5 overflow-hidden rounded bg-white/10"><div className="h-full bg-violet-400 transition-all" style={{ width: `${Math.round((job.progress || 0) * 100)}%` }} /></div>
            <div className="mt-3 space-y-1.5">
              {(job.actions || []).map((a: any, i: number) => (
                <div key={i} className="flex items-center gap-2 text-xs">
                  {a.status === "succeeded" ? <CheckCircle2 className="h-3.5 w-3.5 text-emerald-300" /> : a.status === "failed" ? <AlertCircle className="h-3.5 w-3.5 text-red-300" /> : <Loader2 className="h-3.5 w-3.5 animate-spin text-white/40" />}
                  <span className="w-40 truncate text-white/70">{a.name}</span>
                  <span className="text-white/40">{a.message}</span>
                </div>
              ))}
            </div>
            {job.status !== "running" && job.status !== "queued" && (
              <div className="mt-3 flex items-center gap-2 text-[11px] text-white/45">
                {(job.results || []).length > 0
                  ? <>构建完成：请先在下方预览并校正每个动作的朝向，确认后才会出现在作品墙。</>
                  : <>没有成功动作，请查看上方错误。</>}
              </div>
            )}
          </div>
        )}

        {!!job?.results?.length && (
          <div className="glass mt-4 rounded-2xl p-4">
            <div className="mb-1 text-sm font-medium">动作预览与朝向纠正</div>
            <div className="mb-3 text-[11px] leading-5 text-white/45">
              逐帧静态序列直接按时间轴播放；拖到满意视角后点“确认上墙”，当前镜头会一起保存为海报与开场取景。
            </div>
            <div className={`grid gap-4 ${job.results.length === 1 ? "mx-auto w-full max-w-3xl" : "lg:grid-cols-2"}`}>
              {job.results.map((it: any) => {
                const pose = poses[it.id] || { rot: [0, 0, 0], pos: [0, 0, 0], scale: 1 };
                const ok = published[it.id];
                const few = it.mode !== "static-3dgs-sequence" && Number(it.frames || 0) > 0 && Number(it.frames) < 12;
                return (
                  <div key={it.id} className="overflow-hidden rounded-xl border border-white/10 bg-black/20">
                    <iframe
                      title={it.title}
                      src={previewUrl(it)}
                      ref={(el) => { previewRefs.current[it.id] = el; }}
                      className="aspect-video w-full border-0 bg-black"
                      allow="autoplay; fullscreen"
                    />
                    <div className="flex flex-wrap items-center gap-2 p-2.5">
                      <span className="min-w-0 flex-1 truncate text-xs text-white/70">{it.title}</span>
                      <span className="text-[10px] text-white/35">{it.points?.toLocaleString?.() || it.points} 点 · {it.duration}s</span>
                      {(["x", "y", "z"] as const).map((axis, i) => (
                        <label key={axis} className="flex items-center gap-1 text-[10px] text-white/40">
                          {axis.toUpperCase()}
                          <input
                            type="number" step={5} value={pose.rot[i]}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              setPoses((p) => ({ ...p, [it.id]: { ...pose, rot: pose.rot.map((x, j) => j === i ? v : x) as [number, number, number] } }));
                            }}
                            className="w-14 rounded border border-white/10 bg-white/5 px-1 py-0.5 text-white/70"
                          />
                        </label>
                      ))}
                      <button
                        disabled={!!ok || pubBusy === it.id || few}
                        onClick={() => publishItem(it)}
                        title={few ? "少于 12 帧只能作为测试预览，补帧后才能上墙" : ""}
                        className="ml-auto rounded-lg bg-emerald-500/90 px-2.5 py-1.5 text-[11px] font-medium text-black hover:bg-emerald-400 disabled:opacity-40"
                      >
                        {ok ? "已上墙" : few ? "少帧不可上墙" : pubBusy === it.id ? "发布中…" : "确认上墙"}
                      </button>
                      {ok && <Link to="/wall" className="text-[11px] text-violet-300 hover:text-violet-200">作品墙 ↗</Link>}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
