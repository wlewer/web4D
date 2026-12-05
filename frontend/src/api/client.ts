import axios from "axios";
import type {
  Asset,
  Engine,
  GenerationOptions,
  GenerationRun,
  ListOut,
  Page,
  PipelineTask,
  Project,
  RigConfig,
} from "@/types";

// 业务接口：base 为空时走 Vite proxy / Nginx，不写死后端地址
export const buildApiUrl = (path: string) => `/api/v1${path}`;

export const http = axios.create({ timeout: 30000 });

export const api = {
  listProjects: () => http.get<ListOut<Project>>(buildApiUrl("/projects")),
  createProject: (body: { name: string; description?: string }) =>
    http.post<Project>(buildApiUrl("/projects"), body),
  getSettings: () => http.get(buildApiUrl("/settings")),
  runGeneration: (body: {
    project_id: string;
    views?: number;
    backend?: string;
    source_asset_id?: string;
  } & GenerationOptions) => http.post<PipelineTask>(buildApiUrl("/generation/run"), body),
  listTasks: () => http.get<PipelineTask[]>(buildApiUrl("/generation/tasks")),
  listRuns: (projectId?: string) => {
    const query = new URLSearchParams({ limit: "50" });
    if (projectId) query.set("project_id", projectId);
    return http.get<GenerationRun[]>(buildApiUrl(`/generation/runs?${query.toString()}`));
  },
  listAssets: (projectId?: string) => {
    const query = new URLSearchParams({ page_size: "100" });
    if (projectId) query.set("project_id", projectId);
    return http.get<ListOut<Asset>>(buildApiUrl(`/assets?${query.toString()}`));
  },
  uploadSource: (projectId: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return http.post<Asset>(buildApiUrl(`/projects/${projectId}/source`), form, {
      timeout: 120000,
    });
  },
  getRig: () => http.get(buildApiUrl("/studio/rig")),
  getProjectRig: (projectId: string) =>
    http.get<RigConfig>(buildApiUrl(`/studio/projects/${projectId}/rig`)),
  updateProjectRig: (projectId: string, rig: RigConfig) =>
    http.put<{ ok: boolean; rig: RigConfig }>(
      buildApiUrl(`/studio/projects/${projectId}/rig`),
      rig
    ),
  listEngines: () => http.get<Page<Engine>>(buildApiUrl("/engines")),
  submit4D: (form: FormData, onUploadProgress?: (e: { loaded: number; total?: number }) => void) =>
    http.post(buildApiUrl("/submissions"), form, {
      timeout: 0,
      onUploadProgress: (e) => onUploadProgress?.({ loaded: e.loaded, total: e.total }),
    }),
  getSubmission: (id: string) => http.get(buildApiUrl(`/submissions/${id}`)),
  listSubmissions: () => http.get(buildApiUrl("/submissions")),
  publishSubmission: (id: string, pose: {
    rotation: number[]; position: number[]; scale: number; camera?: number[];
  }) => http.post(buildApiUrl(`/submissions/${id}/publish`), pose),
};
