export class ApiError extends Error {
  status: number;
  data: unknown;

  constructor(message: string, status: number, data?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.data = data;
  }
}

export async function apiRequest<T = unknown>(
  method: string,
  path: string,
  body?: unknown,
  init?: RequestInit
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...(init?.headers as Record<string, string> | undefined),
  };

  let requestBody: BodyInit | undefined = init?.body ?? undefined;
  if (method !== "GET" && method !== "HEAD" && body !== undefined && body !== null) {
    if (body instanceof FormData) {
      requestBody = body;
    } else {
      headers["Content-Type"] = "application/json";
      requestBody = JSON.stringify(body);
    }
  }

  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      method,
      credentials: "same-origin",
      headers,
      body: requestBody,
    });
  } catch (networkErr) {
    throw new ApiError("网络请求失败，请检查服务连通性", 0, networkErr);
  }

  const ct = res.headers.get("content-type") || "";
  let data: any = null;
  if (ct.includes("application/json")) {
    try {
      data = await res.json();
    } catch {
      data = null;
    }
  } else {
    const text = await res.text().catch(() => "");
    if (text.trim().startsWith("<!") || text.trim().startsWith("<html")) {
      data = {
        message:
          res.status === 403
            ? "请求被网关或 WAF 拦截 (403)"
            : `服务返回异常 (${res.status})`,
      };
    } else if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { message: text };
      }
    }
  }

  if (res.status === 401) {
    window.dispatchEvent(
      new CustomEvent("homenet:unauthorized", { detail: { path } })
    );
    throw new ApiError(
      data?.error || data?.message || "会话已过期，请重新登录",
      401,
      data
    );
  }

  if (!res.ok) {
    throw new ApiError(
      data?.error || data?.message || `请求失败 (${res.status})`,
      res.status,
      data
    );
  }

  return data as T;
}

export const apiGet = <T = any>(path: string, init?: RequestInit) =>
  apiRequest<T>("GET", path, undefined, init);

export const apiPost = <T = any>(path: string, body?: unknown, init?: RequestInit) =>
  apiRequest<T>("POST", path, body, init);

export const apiPatch = <T = any>(path: string, body?: unknown, init?: RequestInit) =>
  apiRequest<T>("PATCH", path, body, init);

export const apiPut = <T = any>(path: string, body?: unknown, init?: RequestInit) =>
  apiRequest<T>("PUT", path, body, init);

export const apiDelete = <T = any>(path: string, body?: unknown, init?: RequestInit) =>
  apiRequest<T>("DELETE", path, body, init);
