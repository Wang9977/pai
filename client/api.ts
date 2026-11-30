export class ApiError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}

export async function api<T>(path: string, options?: { method: string; body?: unknown }): Promise<T> {
  const response = import.meta.env.VITE_STATIC_MODE === "true"
    ? await (await import("./static-api.js")).staticApi(path, options)
    : await fetch(`/api${path}`, {
    method: options?.method ?? "GET",
    credentials: "same-origin",
    headers: options?.body === undefined ? undefined : { "Content-Type": "application/json" },
    body: options?.body === undefined ? undefined : JSON.stringify(options.body),
    });
  if (!response.ok) {
    const body: unknown = await response.json();
    throw new ApiError(response.status, body && typeof body === "object" && "error" in body && typeof body.error === "string"
      ? body.error : `请求失败 (${response.status})`);
  }
  if (response.status === 204) return undefined as T;
  return response.json();
}
