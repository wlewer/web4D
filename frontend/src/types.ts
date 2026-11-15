export interface Project {
  id: string;
  name: string;
  description: string;
  rig_config: Record<string, unknown>;
  created_at: string;
}

export interface Asset {
  id: string;
  project_id: string;
  name: string;
  kind: string;
  manifest_path: string;
  status: string;
  created_at: string;
}

export interface PipelineTask {
  id: string;
  project_id: string;
  stage: string;
  backend: string;
  status: string;
  progress: number;
  log: string;
  created_at: string;
}

export interface GenerationRun {
  id: string;
  project_id: string;
  run_id: string;
  backend: string;
  status: string;
  progress: number;
  log: string;
  asset_id: string | null;
  created_at: string;
  updated_at: string;
}

// 动态引擎注册表条目（对应后端 engine_adapters 表；Web4D 的「引擎动态控制」标准化载体）
export interface Engine {
  id: string;
  key: string;
  name: string;
  kind: string;
  enabled: boolean;
  gpu_tier: string;
  params: Record<string, unknown>;
  created_at: string;
}

export interface RigConfig {
  camera_count: number;
  radius: number;
  height: number;
  trajectory: "orbit" | "spiral" | "dolly";
  duration_sec: number;
}

export interface GenerationOptions {
  duration_sec?: number;
  source_asset_id?: string;
  trajectory?: RigConfig["trajectory"];
}

export interface ListOut<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
}

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
}

// 模块技术台账（ModuleRegistry）：跨 agent 可追溯的功能/开源技术/版本修复痕迹
export interface Module {
  id: string;
  key: string;
  name: string;
  stage: string; // planning | in_dev | landed
  description: string;
  open_source_tech: { libs: string[]; note: string };
  optimization_notes: string;
  created_at: string;
  updated_at: string;
}

export interface ModuleChangelog {
  id: string;
  module_id: string;
  version: string;
  summary: string;
  tech_notes: string;
  created_at: string;
}
