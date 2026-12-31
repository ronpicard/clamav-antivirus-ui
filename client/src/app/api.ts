export const api = (path: string, init?: RequestInit) => fetch(path, init);

/** Send `body` as JSON (when given) and return the parsed reply; throws the server's message on failure. */
export async function requestJson<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const r = await api(path, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const reply = await r.json().catch(() => null);
  if (!r.ok) throw new Error(reply?.error || `Request failed (HTTP ${r.status})`);
  return reply as T;
}

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
