import { errorFromResponse } from "./api-error";

/**
 * Browser-side calls go through the same-origin BFF at /api/lk. The JWT stays in
 * an httpOnly cookie and is attached to the upstream request by the route
 * handler, so no token is ever readable from client JavaScript.
 */
export async function apiClient<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const isForm = typeof FormData !== "undefined" && init.body instanceof FormData;
  if (init.body && !isForm && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  headers.set("Accept", "application/json");
  const response = await fetch(`/api/lk${path}`, {
    ...init,
    headers,
    credentials: "same-origin",
  });
  if (!response.ok) {
    /* A throttled or unavailable API is a whole-workspace condition, not a
     * per-widget one; the shell listens for this and explains it once. */
    if (typeof window !== "undefined" && (response.status === 429 || response.status === 503)) {
      window.dispatchEvent(
        new CustomEvent("lk:service-pressure", {
          detail: { status: response.status, retryAfter: response.headers.get("Retry-After") },
        }),
      );
    }
    throw await errorFromResponse(response);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export async function apiPost<T>(path: string, body: unknown): Promise<T> {
  return apiClient<T>(path, { method: "POST", body: JSON.stringify(body) });
}

export async function apiPatch<T>(path: string, body: unknown): Promise<T> {
  return apiClient<T>(path, { method: "PATCH", body: JSON.stringify(body) });
}

export async function apiPut<T>(path: string, body: unknown): Promise<T> {
  return apiClient<T>(path, { method: "PUT", body: JSON.stringify(body) });
}

export async function apiDelete<T>(path: string): Promise<T> {
  return apiClient<T>(path, { method: "DELETE" });
}

/**
 * Uploads a multipart form (for example a source archive). Content-Type is left
 * unset on purpose so the browser adds the boundary.
 */
export async function apiUpload<T>(path: string, form: FormData): Promise<T> {
  return apiClient<T>(path, { method: "POST", body: form });
}
