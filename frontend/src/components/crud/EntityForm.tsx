import { useEffect, useState } from "react";

export interface FieldDef {
  name: string;
  label: string;
  type?: "text" | "number" | "textarea" | "select";
  options?: { label: string; value: string }[];
  placeholder?: string;
}

/**
 * 配置驱动通用表单：字段声明即渲染，提交回传 values。
 * 未来「编辑项目 / 编辑引擎参数 / 编辑采集棚配置」等表单共用，避免重复造表单。
 */
export default function EntityForm({
  fields,
  initial,
  onSubmit,
  submitText = "保存",
}: {
  fields: FieldDef[];
  initial?: Record<string, unknown>;
  onSubmit: (values: Record<string, unknown>) => void | Promise<void>;
  submitText?: string;
}) {
  const [values, setValues] = useState<Record<string, unknown>>(initial ?? {});
  // initial 变化（如切换到不同编辑对象）时重置表单，避免脏值滞留
  useEffect(() => {
    setValues(initial ?? {});
  }, [JSON.stringify(initial)]);
  const set = (k: string, v: unknown) => setValues((p) => ({ ...p, [k]: v }));

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        void onSubmit(values);
      }}
    >
      {fields.map((f) => (
        <label key={f.name} className="flex flex-col gap-1 text-sm">
          <span className="text-mist-200">{f.label}</span>
          {f.type === "textarea" ? (
            <textarea
              className="rounded-lg border border-white/10 bg-ink-900/60 px-3 py-2 outline-none focus:border-primary"
              placeholder={f.placeholder}
              value={(values[f.name] as string) ?? ""}
              onChange={(e) => set(f.name, e.target.value)}
            />
          ) : f.type === "select" ? (
            <select
              className="rounded-lg border border-white/10 bg-ink-900/60 px-3 py-2 outline-none focus:border-primary"
              value={(values[f.name] as string) ?? ""}
              onChange={(e) => set(f.name, e.target.value)}
            >
              {f.options?.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          ) : (
            <input
              type={f.type === "number" ? "number" : "text"}
              className="rounded-lg border border-white/10 bg-ink-900/60 px-3 py-2 outline-none focus:border-primary"
              placeholder={f.placeholder}
              value={(values[f.name] as string | number) ?? ""}
              onChange={(e) =>
                set(f.name, f.type === "number" ? Number(e.target.value) : e.target.value)
              }
            />
          )}
        </label>
      ))}
      <button
        type="submit"
        className="mt-1 rounded-xl bg-gradient-to-r from-primary to-primary-blue px-4 py-2.5 text-sm font-semibold text-ink-900 transition hover:brightness-110"
      >
        {submitText}
      </button>
    </form>
  );
}
