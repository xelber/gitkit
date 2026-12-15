// Small fetch wrapper for the GitKit API.
export class ApiError extends Error {
  constructor(message, status, command) {
    super(message);
    this.status = status;
    this.command = command;
  }
}

async function request(method, url, body) {
  const opts = { method, headers: { 'X-GitKit': '1' } };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(url, opts);
  } catch (e) {
    throw new ApiError('Cannot reach the GitKit server. Make sure it is running.', 0);
  }
  const type = res.headers.get('content-type') || '';
  const data = type.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    throw new ApiError((data && data.error) || `Request failed (${res.status})`, res.status, data && data.command);
  }
  return data;
}

function qs(params) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v === undefined || v === null || v === false || v === '') continue;
    p.set(k, v === true ? '1' : String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : '';
}

export const api = {
  get: (url, params) => request('GET', url + qs(params)),
  post: (url, body = {}) => request('POST', url, body),
  patch: (url, body = {}) => request('PATCH', url, body),
  del: (url) => request('DELETE', url),
  qs,
};

/** API scoped to one repository. */
export function repoApi(id) {
  const base = `/api/r/${encodeURIComponent(id)}`;
  return {
    id,
    base,
    get: (p, params) => api.get(base + p, params),
    post: (p, body) => api.post(base + p, body),
    fileUrl: (path, rev) => `${base}/file${qs({ path, rev })}`,
  };
}
