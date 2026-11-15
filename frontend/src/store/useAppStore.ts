import { create } from "zustand";
import { api } from "@/api/client";
import type {
  Asset,
  Engine,
  GenerationOptions,
  PipelineTask,
  Project,
} from "@/types";

interface AppState {
  projects: Project[];
  tasks: PipelineTask[];
  assets: Asset[];
  engines: Engine[];
  currentProjectId: string | null;
  loadProjects: () => Promise<void>;
  createProject: (name: string, description?: string) => Promise<Project>;
  loadTasks: () => Promise<void>;
  loadAssets: (projectId?: string) => Promise<void>;
  loadEngines: () => Promise<void>;
  runGen: (
    projectId: string,
    backend?: string,
    views?: number,
    options?: GenerationOptions
  ) => Promise<void>;
  setCurrent: (id: string | null) => void;
}

export const useAppStore = create<AppState>((set, get) => ({
  projects: [],
  tasks: [],
  assets: [],
  engines: [],
  currentProjectId: null,

  loadProjects: async () => {
    const { data } = await api.listProjects();
    set({ projects: data.items });
  },

  createProject: async (name, description = "") => {
    const { data } = await api.createProject({ name, description });
    await get().loadProjects();
    return data;
  },

  loadTasks: async () => {
    const { data } = await api.listTasks();
    set({ tasks: data });
  },

  loadAssets: async (projectId) => {
    const { data } = await api.listAssets(projectId ?? undefined);
    set({ assets: data.items });
  },

  loadEngines: async () => {
    const { data } = await api.listEngines();
    set({ engines: data.items });
  },

  runGen: async (projectId, backend = "mock", views = 24, options = {}) => {
    await api.runGeneration({
      project_id: projectId,
      views,
      backend,
      ...options,
    });
    await get().loadTasks();
    await get().loadAssets(projectId);
  },

  setCurrent: (id) => set({ currentProjectId: id }),
}));
