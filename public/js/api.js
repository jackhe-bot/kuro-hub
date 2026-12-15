/**
 * HomeNet Hub — Fetch API Client
 * Cookie-authenticated JSON client with 401 session-expiry broadcast.
 */

export async function apiRequest(method, path, body, { signal } = {}) {
  const headers = {
    Accept: 'application/json',
  };
  const init = {
    method: method.toUpperCase(),
    credentials: 'same-origin',
    headers,
  };
  if (signal) init.signal = signal;

  if (body !== undefined && body !== null && init.method !== 'GET' && init.method !== 'HEAD') {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  let res;
  try {
    res = await fetch(path, init);
  } catch (networkErr) {
    if (networkErr?.name === 'AbortError' || signal?.aborted) {
      const abortErr = new Error('请求已取消');
      abortErr.name = 'AbortError';
      abortErr.aborted = true;
      abortErr.status = 0;
      abortErr.cause = networkErr;
      throw abortErr;
    }
    const err = new Error('无法连接到 Kuro Hub 服务，请检查网络或服务状态');
    err.cause = networkErr;
    err.status = 0;
    throw err;
  }

  const contentType = res.headers.get('content-type') || '';
  let data = null;
  if (contentType.includes('application/json')) {
    try {
      data = await res.json();
    } catch {
      data = null;
    }
  } else {
    const text = await res.text().catch(() => '');
    const isHtml = /^\s*<!doctype|^\s*<html/i.test(text);
    if (isHtml) {
      data = { message: res.status === 403 ? '请求被网关或 WAF 拦截 (403)' : `服务返回异常 (${res.status})` };
    } else {
      data = text ? { message: text } : null;
    }
  }

  if (res.status === 401) {
    window.dispatchEvent(new CustomEvent('homenet:unauthorized', { detail: { path } }));
    const err = new Error((data && (data.error || data.message)) || '会话已失效，请重新登录');
    err.status = 401;
    err.data = data;
    throw err;
  }

  if (!res.ok) {
    const err = new Error((data && (data.error || data.message)) || `请求失败 (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }

  return data;
}

export const apiGet = (path, opts) => apiRequest('GET', path, undefined, opts);
export const apiPost = (path, body) => apiRequest('POST', path, body);
export const apiPatch = (path, body) => apiRequest('PATCH', path, body);
export const apiPut = (path, body) => apiRequest('PUT', path, body);
export const apiDelete = (path, body) => apiRequest('DELETE', path, body);
