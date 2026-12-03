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

type ActionGroup = { id: string; name: string; files: File[]; duration: number };

const fmtSize = (n: number) => (n > 1 << 30 ? `${(n / 1073741824).toFixed(2)} GB` : `${(n / 1048576).toFixed(1)} MB`);
const natural = (a: File, b: File) => {
  const na = Number((a.name.match(/\d+/g) || []).pop() || 0);
  const nb = Number((b.name.match(/\d+/g) || []).pop() || 0);
  return na - nb || a.name.localeCompare(b.name);
};

export default function Submit4D() {
  const dirRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const posterRef = useRef<HTMLInputElement>(null);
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
    setPubBusy(it.id); setError("");
    try {
      await api.publishSubmission(it.id, { rotation: pose.rot, position: pose.pos, scale: pose.scale });
      setPublished((p) => ({ ...p, [it.id]: true }));
    } catch (e: any) {
      setError(e?.response?.data?.detail || e.message || "发布失败");
    } finally {
      setPubBusy("");
    }
  }

  const totalFiles = actions.reduce((n, a) => n + a.files.length, 0);
  const totalBytes = actions.reduce((n, a) => n + a.files.reduce((s, f) => s + f.size, 0), 0);

  function addGroups(groups: { name: string; files: File[] }[]) {
    setActions((prev) => {
      const names = new Set(prev.map((a) => a.name));
      return [
        ...prev,
        ...groups
          .filter((g) => g.files.length)
          .map((g) => {
            let name = g.name || `动作 ${prev.length + 1}`;
            let i = 2;
            while (names.has(name)) name = `${g.name || "动作"}-${i++}`;
            names.add(name);
            const files = [...g.files].sort(natural);
            return { id: `${Date.now()}-${Math.random()}`, name, files, duration: Math.max(1, +(files.length / Math.max(1, fps)).toFixed(2)) };
          }),
      ];
    });
  }

  function onDir(e: ChangeEvent<HTMLInputElement>) {
    const list = Array.from(e.target.files || []);
    const map = new Map<string, File[]>();
    for (const f of list) {
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || "";
      const root = rel.includes("/") ? rel.split("/")[0] : f.name.replace(/\.ply$/i, "");
      if (!map.has(root)) map.set(root, []);
      map.get(root)!.push(f);
    }
    addGroups([...map].map(([name, files]) => ({ name, files })));
    e.target.value = "";
  }

  function onFiles(e: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files || []);
    addGroups([{ name: `动作 ${actions.length + 1}`, files }]);
    e.target.value = "";
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    const files = Array.from(e.dataTransfer.files || []);
    addGroups([{ name: `动作 ${actions.length + 1}`, files }]);
  }

  const valid = useMemo(() => {
    if (!title.trim()) return "请填写作品名称";
    if (!license) return "请确认拥有素材授权";
    if (!actions.length) return "请至少添加一个动作";
    for (const a of actions) {
      if (a.files.length < 2) return `动作「${a.name}」至少需要 2 帧`;
      if (a.files.length < 12 && !allowFew) return `动作「${a.name}」少于 12 帧；请补帧或勾选允许少帧`;
      if (!(a.duration > 0)) return `动作「${a.name}」时长必须 >0`;
    }
    return "";
  }, [title, license, actions, allowFew]);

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
      title: title.trim(), description, fps, license_ok: license, allow_few_frames: allowFew, actions: specs,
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

  return (
    <div className="h-full overflow-y-auto px-6 py-5 text-white scrollbar-hide">
      <div className="mx-auto max-w-6xl">
        <div className="mb-4 flex items-end justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold tracking-wide">4D 资产提交</h1>
            <p className="mt-1 max-w-3xl text-xs leading-5 text-white/50">
              逐帧 PLY → 4DGS（拟合运动学 → ONNX + motion.bin）。一个「动作」是一组有序帧；多个动作共享作品名、每个动作单独成卡。
            </p>
          </div>
          <Link to="/wall" className="rounded-lg border border-white/10 px-3 py-2 text-xs text-white/70 hover:bg-white/5">返回作品墙</Link>
        </div>

        <div className="mb-4 flex items-center gap-2 text-[11px] text-white/50">
          {["选择动作与帧", "参数与海报", "构建并上墙"].map((s, i) => (
            <div key={s} className="flex items-center gap-2">
              <span className={`flex h-5 w-5 items-center justify-center rounded-full border ${i === 0 ? "border-violet-400 text-violet-200" : "border-white/15"}`}>{i + 1}</span>
              <span>{s}</span>
              {i < 2 && <span className="mx-1 h-px w-8 bg-white/10" />}
            </div>
          ))}
        </div>

        <div className="grid gap-4 lg:grid-cols-[1.55fr_1fr]">
          <div className="space-y-3">
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={onDrop}
              className="glass rounded-2xl border border-dashed border-white/15 p-5 text-center"
            >
              <UploadCloud className="mx-auto mb-2 h-8 w-8 text-violet-300/80" />
              <div className="text-sm font-medium">拖拽 PLY 文件，或选择动作文件夹</div>
              <div className="mt-1 text-[11px] text-white/40">支持多选；文件夹会被识别为一个动作（4DGS 逐帧导出：time_00000.ply…）</div>
              <div className="mt-3 flex justify-center gap-2">
                <button disabled={busy} onClick={() => dirRef.current?.click()} className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs hover:bg-white/10 disabled:opacity-40">
                  <FolderOpen className="h-3.5 w-3.5" /> 选择文件夹
                </button>
                <button disabled={busy} onClick={() => fileRef.current?.click()} className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs hover:bg-white/10 disabled:opacity-40">
                  <FileStack className="h-3.5 w-3.5" /> 选择 PLY 文件
                </button>
              </div>
              <input ref={dirRef} type="file" multiple accept=".ply" className="hidden" onChange={onDir} />
              <input ref={fileRef} type="file" multiple accept=".ply" className="hidden" onChange={onFiles} />
            </div>

            {actions.map((a, i) => (
              <div key={a.id} className="glass rounded-xl p-3">
                <div className="flex items-center gap-2">
                  <input
                    className={`${inputCls} !w-56 !py-1.5`}
                    value={a.name}
                    disabled={busy}
                    onChange={(e) => setActions((prev) => prev.map((x) => x.id === a.id ? { ...x, name: e.target.value } : x))}
                  />
                  <span className="text-[11px] text-white/45">{a.files.length} 帧 · {fmtSize(a.files.reduce((s, f) => s + f.size, 0))}</span>
                  <div className="ml-auto flex items-center gap-2">
                    <label className="text-[11px] text-white/45">时长</label>
                    <input
                      type="number" min={0.5} step={0.1} value={a.duration} disabled={busy}
                      onChange={(e) => setActions((prev) => prev.map((x) => x.id === a.id ? { ...x, duration: Number(e.target.value) } : x))}
                      className={`${inputCls} !w-20 !py-1`}
                    />
                    <span className="text-[11px] text-white/40">秒</span>
                    <button disabled={busy} onClick={() => setActions((prev) => prev.filter((x) => x.id !== a.id))} className="rounded p-1 text-white/35 hover:bg-red-500/10 hover:text-red-300">
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
                <div className="mt-1.5 truncate text-[11px] text-white/35">
                  {a.files[0]?.name} → {a.files[a.files.length - 1]?.name}
                  {a.files.length < 12 && <span className="ml-2 text-amber-300/80">少于 12 帧，σT 不可辨识</span>}
                </div>
              </div>
            ))}
            {actions.length > 0 && (
              <button disabled={busy} onClick={() => dirRef.current?.click()} className="inline-flex items-center gap-1 text-xs text-violet-300/80 hover:text-violet-200 disabled:opacity-40">
                <Plus className="h-3.5 w-3.5" /> 再添加一个动作
              </button>
            )}
          </div>

          <div className="glass space-y-3 rounded-2xl p-4">
            <div>
              <label className="mb-1 block text-[11px] text-white/45">作品名称</label>
              <input className={inputCls} value={title} disabled={busy} placeholder="例如：舞者 · 三个动作" onChange={(e) => setTitle(e.target.value)} />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-white/45">简介（作品墙/卡片说明）</label>
              <textarea className={`${inputCls} h-20 resize-none`} value={description} disabled={busy} placeholder="来源、动作内容、授权说明…" onChange={(e) => setDescription(e.target.value)} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-[11px] text-white/45">帧率 FPS</label>
                <input type="number" min={1} max={120} className={inputCls} value={fps} disabled={busy} onChange={(e) => setFps(Number(e.target.value))} />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-white/45">总帧 / 动作</label>
                <div className="rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-sm text-white/60">{totalFiles} 帧 · {fmtSize(totalBytes)}</div>
              </div>
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-white/45">开场海报（可选，png/jpg/webp）</label>
              <div className="flex items-center gap-3">
                <button disabled={busy} onClick={() => posterRef.current?.click()} className="rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs hover:bg-white/10 disabled:opacity-40">选择海报</button>
                {poster && <span className="truncate text-[11px] text-white/50">{poster.name}</span>}
                {poster && <button onClick={() => setPoster(null)} className="text-[11px] text-white/40 hover:text-red-300">移除</button>}
              </div>
              <input ref={posterRef} type="file" accept=".png,.jpg,.jpeg,.webp" className="hidden" onChange={(e) => setPoster(e.target.files?.[0] || null)} />
              {posterUrl && <img src={posterUrl} alt="poster" className="mt-2 h-24 w-full rounded-lg object-cover opacity-80" />}
            </div>
            <label className="flex items-start gap-2 text-[11px] leading-5 text-white/55">
              <input type="checkbox" checked={allowFew} disabled={busy} onChange={(e) => setAllowFew(e.target.checked)} className="mt-0.5" />
              允许少于 12 帧（σT 不可辨识，动作时间窗可能不准）
            </label>
            <label className="flex items-start gap-2 text-[11px] leading-5 text-white/55">
              <input type="checkbox" checked={license} disabled={busy} onChange={(e) => setLicense(e.target.checked)} className="mt-0.5" />
              我确认拥有这些 PLY 帧的著作权/肖像权/授权，允许在本机展示
            </label>

            {error && <div className="flex gap-2 rounded-lg border border-red-400/20 bg-red-500/10 p-2 text-[11px] leading-4 text-red-200"><AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{error}</div>}

            <button
              disabled={busy || !!valid}
              onClick={submit}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-violet-500 px-4 py-2.5 text-sm font-medium text-white hover:bg-violet-400 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <UploadCloud className="h-4 w-4" />}
              {phase === "edit" ? "提交并开始构建" : phase === "uploading" ? `上传中 ${uploadPct}%` : phase === "building" ? "构建中…" : "再次提交"}
            </button>
            {phase === "edit" && valid && <div className="text-center text-[11px] text-white/35">{valid}</div>}
          </div>
        </div>

        {job && (
          <div className="glass mt-4 rounded-2xl p-4">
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
              每个动作是一个 4D 文件（ONNX + motion.bin）；先在这里看时间轴/拖动视角，调整 X/Y/Z 初始旋转，确认后才上墙。
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              {job.results.map((it: any) => {
                const pose = poses[it.id] || { rot: [0, 0, 0], pos: [0, 0, 0], scale: 1 };
                const ok = published[it.id];
                return (
                  <div key={it.id} className="overflow-hidden rounded-xl border border-white/10 bg-black/20">
                    <iframe
                      title={it.title}
                      src={previewUrl(it)}
                      className="h-56 w-full border-0 bg-black"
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
                        disabled={!!ok || pubBusy === it.id}
                        onClick={() => publishItem(it)}
                        className="ml-auto rounded-lg bg-emerald-500/90 px-2.5 py-1.5 text-[11px] font-medium text-black hover:bg-emerald-400 disabled:opacity-40"
                      >
                        {ok ? "已上墙" : pubBusy === it.id ? "发布中…" : "确认上墙"}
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
