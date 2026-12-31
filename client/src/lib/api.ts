export class ApiError extends Error {
  constructor(message: string, readonly reply: Record<string, unknown> | null) {
    super(message);
  }
}

/** Send `body` as JSON (when given) and return the parsed reply; throws the server's message on failure. */
export async function requestJson<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("The background service isn't answering. Try closing and reopening the app.", null);
  }
  const reply = await response.json().catch(() => null);
  // Some actions answer 200 with { ok: false } when the command itself failed.
  if (!response.ok || reply?.ok === false) {
    const fallback = response.ok ? "The command didn't succeed." : `Request failed (HTTP ${response.status}).`;
    const message = reply?.error || reply?.message || reply?.detail || fallback;
    throw new ApiError(reply?.hint ? `${message} ${reply.hint}` : message, reply);
  }
  return reply as T;
}

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
