import { isTauri } from "../lib/platform";

const URL_STORAGE_KEY = "agenthub_server_url";
const TOKEN_STORAGE_KEY = "agenthub_jwt";

export function getHubUrl(): string {
  const saved = localStorage.getItem(URL_STORAGE_KEY);
  if (saved && saved.trim()) {
    return saved.trim().replace(/\/+$/, "");
  }
  if (typeof window !== "undefined" && !isTauri() && window.location.origin.startsWith("http")) {
    return window.location.origin;
  }
  return "http://127.0.0.1:8000";
}

export function setHubUrl(url: string): string {
  const clean = url.trim().replace(/\/+$/, "");
  if (clean) {
    localStorage.setItem(URL_STORAGE_KEY, clean);
  } else {
    localStorage.removeItem(URL_STORAGE_KEY);
  }
  return getHubUrl();
}

export function getJwt(): string | null {
  return localStorage.getItem(TOKEN_STORAGE_KEY);
}

export function setJwt(token: string | null): void {
  if (token) {
    localStorage.setItem(TOKEN_STORAGE_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  }
}

export class ApiError extends Error {
  status: number;
  meta?: Record<string, unknown>;

  constructor(status: number, message: string, meta?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.meta = meta;
  }
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit & { auth?: boolean } = {}
): Promise<T> {
  const { auth = true, headers, ...rest } = options;
  const reqHeaders: Record<string, string> = {
    "Content-Type": "application/json",
    ...(headers as Record<string, string> | undefined),
  };
  if (auth) {
    const jwt = getJwt();
    if (jwt) {
      reqHeaders["Authorization"] = `Bearer ${jwt}`;
    }
  }
  const resp = await fetch(`${getHubUrl()}${path}`, {
    ...rest,
    headers: reqHeaders,
  });

  if (!resp.ok) {
    let message = `HTTP ${resp.status}`;
    let meta: Record<string, unknown> | undefined;
    try {
      const data = await resp.json();
      if (typeof data?.detail === "string") message = data.detail;
      if (data?.meta) meta = data.meta;
    } catch {
      // Ignore parse failure
    }
    throw new ApiError(resp.status, message, meta);
  }
  return resp.json() as Promise<T>;
}
