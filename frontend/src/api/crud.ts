import axios from "axios";
import type { Page } from "@/types";

/** 通用分页拉取助手：与后端 crud_router 的分页信封(items/total/page/page_size)对齐。 */
export const crudHttp = axios.create({ timeout: 30000 });

export async function fetchPage<T>(
  resource: string,
  params: Record<string, unknown> = {}
): Promise<Page<T>> {
  const { data } = await crudHttp.get<Page<T>>(`/api/v1${resource}`, { params });
  return data;
}
