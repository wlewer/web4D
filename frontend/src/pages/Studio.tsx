import { useEffect, useRef, useState } from "react";
import axios from "axios";
import * as THREE from "three";
import { Play, Save, Upload } from "lucide-react";
import { api } from "@/api/client";
import { useAppStore } from "@/store/useAppStore";
import type { Asset, RigConfig } from "@/types";

const DEFAULT_RIG: RigConfig = {
  camera_count: 24,
  radius: 2.0,
  height: 1.2,
  trajectory: "orbit",
  duration_sec: 10,
};

const TRAJECTORIES: { value: RigConfig["trajectory"]; label: string }[] = [
  { value: "orbit", label: "环绕 Orbit" },
  { value: "spiral", label: "螺旋 Spiral" },
  { value: "dolly", label: "推拉 Dolly" },
];

function errorMessage(error: unknown): string {
  if (axios.isAxiosError(error)) {
    const detail = error.response?.data?.detail;
    if (typeof detail === "string") return detail;
    return error.message;
  }
  return error instanceof Error ? error.message : "操作失败";
}

export default function Studio() {
  const mountRef = useRef<HTMLDivElement>(null);
  const rigGroupRef = useRef<THREE.Group | null>(null);
  const ringRef = useRef<THREE.Mesh | null>(null);
  const projects = useAppStore((s) => s.projects);
  const current = useAppStore((s) => s.currentProjectId);
  const runGen = useAppStore((s) => s.runGen);
  const engines = useAppStore((s) => s.engines);
  const loadEngines = useAppStore((s) => s.loadEngines);

  const [engineKey, setEngineKey] = useState("cpu-preview");
  const [rig, setRig] = useState<RigConfig>(DEFAULT_RIG);
  const [sources, setSources] = useState<Asset[]>([]);
  const [sourceId, setSourceId] = useState("");
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState("");
  const project = projects.find((p) => p.id === current) ?? projects[0];

  // 3D 场景只创建一次；机位环由下方 effect 按 rig 参数增量更新，避免滑动条导致 WebGL 重建。
  useEffect(() => {
    const mount = mountRef.current!;
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(
      50,
      mount.clientWidth / Math.max(1, mount.clientHeight),
      0.1,
      100
    );
    camera.position.set(0, 3.2, 6.2);
    camera.lookAt(0, 0.4, 0);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setSize(mount.clientWidth, mount.clientHeight);
    mount.appendChild(renderer.domElement);

    const group = new THREE.Group();
    rigGroupRef.current = group;

    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(1, 1, 0.08, 40),
      new THREE.MeshBasicMaterial({ color: 0x1a2235 })
    );
    base.userData.fixed = true;
    group.add(base);

    const subject = new THREE.Mesh(
      new THREE.SphereGeometry(0.5, 28, 28),
      new THREE.MeshBasicMaterial({ color: 0x3b82f6 })
    );
    subject.position.y = 0.7;
    subject.userData.fixed = true;
    group.add(subject);
    scene.add(group);

    let raf = 0;
    const animate = () => {
      raf = requestAnimationFrame(animate);
      group.rotation.y += 0.004;
      renderer.render(scene, camera);
    };
    animate();

    const onResize = () => {
      camera.aspect = mount.clientWidth / Math.max(1, mount.clientHeight);
      camera.updateProjectionMatrix();
      renderer.setSize(mount.clientWidth, mount.clientHeight);
    };
    window.addEventListener("resize", onResize);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      group.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        mesh.geometry?.dispose();
        const material = mesh.material;
        if (Array.isArray(material)) material.forEach((m) => m.dispose());
        else material?.dispose();
      });
      renderer.dispose();
      mount.removeChild(renderer.domElement);
      rigGroupRef.current = null;
      ringRef.current = null;
    };
  }, []);

  // 采集棚参数 → 3D 机位环实时更新
  useEffect(() => {
    const group = rigGroupRef.current;
    if (!group) return;

    for (const child of [...group.children]) {
      if (child.userData.isCamera) {
        group.remove(child);
        const mesh = child as THREE.Mesh;
        mesh.geometry.dispose();
        (mesh.material as THREE.Material).dispose();
      }
    }

    const visualRadius = Math.max(1.2, Math.min(4.2, rig.radius * 0.6));
    for (let i = 0; i < rig.camera_count; i++) {
      const angle = (i / rig.camera_count) * Math.PI * 2;
      const cam = new THREE.Mesh(
        new THREE.BoxGeometry(0.16, 0.16, 0.42),
        new THREE.MeshBasicMaterial({ color: 0x22d3ee })
      );
      cam.position.set(
        Math.cos(angle) * visualRadius,
        Math.max(0.15, rig.height * 0.35),
        Math.sin(angle) * visualRadius
      );
      cam.lookAt(0, 0.2, 0);
      cam.userData.isCamera = true;
      group.add(cam);
    }

    if (!ringRef.current) {
      ringRef.current = new THREE.Mesh(
        new THREE.TorusGeometry(visualRadius, 0.025, 8, 72),
        new THREE.MeshBasicMaterial({ color: 0x8b5cf6 })
      );
      ringRef.current.rotation.x = Math.PI / 2;
      ringRef.current.userData.fixed = true;
      group.add(ringRef.current);
    } else {
      const ring = ringRef.current;
      ring.geometry.dispose();
      ring.geometry = new THREE.TorusGeometry(visualRadius, 0.025, 8, 72);
      (ring.material as THREE.MeshBasicMaterial).color.set(
        rig.trajectory === "spiral"
          ? 0x8b5cf6
          : rig.trajectory === "dolly"
            ? 0xf59e0b
            : 0x22d3ee
      );
    }
  }, [rig.camera_count, rig.radius, rig.height, rig.trajectory]);

  useEffect(() => {
    loadEngines();
  }, [loadEngines]);

  useEffect(() => {
    if (!project?.id) return;
    let cancelled = false;
    setMessage("");
    Promise.all([api.getProjectRig(project.id), api.listAssets(project.id)])
      .then(([rigRes, assetRes]) => {
        if (cancelled) return;
        setRig(rigRes.data);
        const sourceItems = assetRes.data.items.filter(
          (a) => a.kind === "source_video"
        );
        setSources(sourceItems);
        setSourceId((prev) =>
          sourceItems.some((a) => a.id === prev) ? prev : (sourceItems[0]?.id ?? "")
        );
      })
      .catch((error) => {
        if (!cancelled) setMessage(errorMessage(error));
      });
    return () => {
      cancelled = true;
    };
  }, [project?.id]);

  const saveRig = async (quiet = false): Promise<boolean> => {
    if (!project) return false;
    setSaving(true);
    if (!quiet) setMessage("");
    try {
      const { data } = await api.updateProjectRig(project.id, rig);
      setRig(data.rig);
      if (!quiet) setMessage("采集棚参数已保存");
      return true;
    } catch (error) {
      setMessage(errorMessage(error));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const uploadSource = async (file?: File) => {
    if (!project || !file) return;
    setUploading(true);
    setMessage("");
    try {
      const { data } = await api.uploadSource(project.id, file);
      setSources((prev) => [data, ...prev]);
      setSourceId(data.id);
      setMessage(`源视频已上传：${data.name}`);
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setUploading(false);
    }
  };

  const handleRun = async () => {
    if (!project) return;
    if (engineKey !== "mock" && !sourceId) {
      setMessage("当前引擎需要源视频，请先上传并选择源视频");
      return;
    }
    if (engineKey === "4danyone" && rig.camera_count % 6 !== 0) {
      setMessage("4DAnyone 的相机数量必须是 6 的倍数（如 6 / 12 / 24）");
      return;
    }
    setRunning(true);
    setMessage("");
    try {
      const saved = await saveRig(true);
      if (!saved) return;
      await runGen(project.id, engineKey, rig.camera_count, {
        duration_sec: rig.duration_sec,
        source_asset_id: sourceId || undefined,
        trajectory: rig.trajectory,
      });
      setMessage("任务已提交，正在后台生成；可到「管线看板」查看状态，完成后在「4D 播放器」加载资产。");
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setRunning(false);
    }
  };

  const busy = uploading || saving || running;
  const visibleEngines = engines.filter(
    (e) => e.enabled && ["cpu-preview", "4danyone", "mock"].includes(e.key)
  );

  return (
    <div className="mx-auto max-w-6xl">
      <h1 className="text-3xl font-semibold neon-text">虚拟采集棚</h1>
      <p className="mt-1 text-sm text-mist-200">
        {project ? `「${project.name}」` : "项目"}：上传单目源视频，配置虚拟相机环与轨迹，生成结果按运行版本保存。
      </p>

      <div className="mt-5 grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="glass relative h-[460px] overflow-hidden lg:col-span-2">
          <div ref={mountRef} className="canvas-full" />
          <div className="pointer-events-none absolute bottom-3 left-3 rounded-lg bg-black/40 px-3 py-1 text-xs text-mist-200">
            {rig.camera_count} 虚拟相机 · 半径 {rig.radius.toFixed(1)} · {rig.trajectory}
          </div>
        </div>

        <div className="glass flex flex-col gap-3 p-5">
          <div className="text-sm font-medium text-mist-100">源视频</div>
          <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-primary/40 bg-primary/5 px-3 py-2 text-xs text-primary hover:bg-primary/10">
            <Upload size={14} />
            {uploading ? "上传中…" : "上传 MP4 / MOV / WebM / MKV"}
            <input
              type="file"
              accept="video/mp4,video/quicktime,video/webm,video/x-matroska,.mkv"
              className="hidden"
              disabled={!project || uploading}
              onChange={(e) => {
                void uploadSource(e.target.files?.[0]);
                e.currentTarget.value = "";
              }}
            />
          </label>
          <select
            value={sourceId}
            onChange={(e) => setSourceId(e.target.value)}
            disabled={sources.length === 0}
            className="rounded-lg border border-white/10 bg-ink-900/60 px-3 py-2 text-xs text-mist-100"
          >
            <option value="">{sources.length ? "选择源视频…" : "尚未上传源视频"}</option>
            {sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>

          <div className="mt-1 text-sm font-medium text-mist-100">推理引擎（动态注册）</div>
          <div className="flex flex-col gap-2">
            {visibleEngines
              .map((e) => (
                <button
                  key={e.key}
                  onClick={() => setEngineKey(e.key)}
                  className={`flex items-center justify-between rounded-lg border px-3 py-2 text-left text-sm transition ${
                    engineKey === e.key
                      ? "border-primary bg-white/10 text-primary"
                      : "border-white/10 bg-white/5 text-mist-100 hover:bg-white/10"
                  }`}
                >
                  <span>{e.name}</span>
                  <span className="text-[10px] text-mist-200">{e.gpu_tier}</span>
                </button>
              ))}
          </div>

          {engineKey === "4danyone" && (
            <div className="rounded-lg border border-amber-400/20 bg-amber-400/5 px-3 py-2 text-[11px] leading-relaxed text-amber-200/80">
              4DAnyone 要求：单人、全身/半身、1080p 以上、竖屏 9:16、至少 121 帧、无大幅运镜。
            </div>
          )}
          {engineKey === "cpu-preview" && (
            <div className="rounded-lg border border-primary/20 bg-primary/5 px-3 py-2 text-[11px] leading-relaxed text-mist-200">
              CPU 2.5D：OpenCV 读取源视频并生成视角相关视差，不运行生成式模型；适合本机验证和分镜预览，不等于真实 4D 重建。
            </div>
          )}

          <div className="text-sm font-medium text-mist-100">采集参数</div>
          <RangeField
            label="相机数量"
            value={rig.camera_count}
            min={3}
            max={48}
            step={1}
            display={`${rig.camera_count} 台`}
            onChange={(value) => setRig((r) => ({ ...r, camera_count: value }))}
          />
          <RangeField
            label="环绕半径"
            value={rig.radius}
            min={0.5}
            max={10}
            step={0.1}
            display={`${rig.radius.toFixed(1)} m`}
            onChange={(value) => setRig((r) => ({ ...r, radius: value }))}
          />
          <RangeField
            label="相机高度"
            value={rig.height}
            min={0}
            max={5}
            step={0.1}
            display={`${rig.height.toFixed(1)} m`}
            onChange={(value) => setRig((r) => ({ ...r, height: value }))}
          />
          <RangeField
            label="生成时长"
            value={rig.duration_sec}
            min={1}
            max={60}
            step={1}
            display={`${rig.duration_sec.toFixed(0)} s`}
            onChange={(value) => setRig((r) => ({ ...r, duration_sec: value }))}
          />
          <div className="flex items-center justify-between border-b border-white/5 pb-2 text-sm">
            <span className="text-mist-200">轨迹类型</span>
            <select
              value={rig.trajectory}
              onChange={(e) =>
                setRig((r) => ({
                  ...r,
                  trajectory: e.target.value as RigConfig["trajectory"],
                }))
              }
              className="rounded-lg border border-white/10 bg-ink-900/60 px-2 py-1 text-xs text-mist-100"
            >
              {TRAJECTORIES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>

          <div className="mt-1 grid grid-cols-2 gap-2">
            <button
              onClick={() => void saveRig()}
              disabled={!project || busy}
              className="flex items-center justify-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2.5 text-sm text-mist-100 transition hover:bg-white/10 disabled:opacity-50"
            >
              <Save size={15} /> {saving ? "保存中…" : "保存参数"}
            </button>
            <button
              onClick={() => void handleRun()}
              disabled={!project || busy}
              className="flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-primary to-primary-violet px-3 py-2.5 text-sm font-semibold text-ink-900 transition hover:brightness-110 disabled:opacity-50"
            >
              <Play size={16} /> {running ? "生成中…" : "运行生成"}
            </button>
          </div>

          {message && (
            <div className="rounded-lg bg-white/5 px-3 py-2 text-[11px] leading-relaxed text-mist-200">
              {message}
            </div>
          )}
          <div className="text-[11px] leading-relaxed text-mist-200">
            生成任务会读取本项目已保存的 rig 配置与所选源素材；每次运行写入独立目录，旧资产不会被覆盖。
          </div>
        </div>
      </div>
    </div>
  );
}

function RangeField({
  label,
  value,
  min,
  max,
  step,
  display,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (value: number) => void;
}) {
  return (
    <div className="border-b border-white/5 pb-2">
      <div className="flex items-center justify-between text-sm">
        <span className="text-mist-200">{label}</span>
        <span className="font-medium">{display}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="mt-2 w-full"
      />
    </div>
  );
}
