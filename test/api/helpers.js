import { createApp } from '../../server/app.js';
import { Store } from '../../server/store.js';
import { tmpDir } from '../fixtures.js';
import http from 'node:http';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

/** Start the app on a random port with an isolated data folder. */
export async function startServer() {
  const home = tmpDir('gitkit-home-');
  const store = new Store(home);
  const app = createApp({ store });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, body, headers = { 'X-GitKit': '1' }) => {
    const res = await fetch(base + url, {
      method,
      headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { status: res.status, data };
  };
  const ok = async (method, url, body) => {
    const r = await call(method, url, body);
    if (r.status >= 400) throw new Error(`${method} ${url} -> ${r.status}: ${JSON.stringify(r.data)}`);
    return r.data;
  };
  return {
    home,
    base,
    call,
    get: (u) => ok('GET', u),
    post: (u, b = {}) => ok('POST', u, b),
    close: () => new Promise((r) => server.close(r)),
  };
}

/** A real Git smart-HTTP server (git http-backend) that needs Basic auth (default user "alice", password "s3cret"). */
export function startGitHttp(projectRoot, { user = 'alice', pass = 's3cret' } = {}) {
  const backend = path.join(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), 'git-http-backend');
  const server = http.createServer((req, res) => {
    const auth = req.headers.authorization || '';
    if (auth !== `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="git"' });
      return res.end('auth required');
    }
    const url = new URL(req.url, 'http://x');
    const cgi = spawn(backend, [], {
      env: {
        GIT_PROJECT_ROOT: projectRoot, GIT_HTTP_EXPORT_ALL: '1', REMOTE_USER: user, REMOTE_ADDR: '127.0.0.1',
        REQUEST_METHOD: req.method, PATH_INFO: decodeURIComponent(url.pathname), QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: req.headers['content-type'] || '', HTTP_CONTENT_ENCODING: req.headers['content-encoding'] || '',
        GIT_HTTP_MAX_REQUEST_BUFFER: '100M', PATH: process.env.PATH,
      },
    });
    req.pipe(cgi.stdin);
    let head = Buffer.alloc(0);
    let headersDone = false;
    cgi.stdout.on('data', (chunk) => {
      if (headersDone) return res.write(chunk);
      head = Buffer.concat([head, chunk]);
      const i = head.indexOf('\r\n\r\n');
      if (i < 0) return;
      headersDone = true;
      let status = 200;
      for (const line of head.slice(0, i).toString().split('\r\n')) {
        const [k, ...v] = line.split(':');
        if (k.toLowerCase() === 'status') status = parseInt(v.join(':'), 10);
        else res.setHeader(k, v.join(':').trim());
      }
      res.writeHead(status);
      res.write(head.slice(i + 4));
    });
    cgi.on('close', () => res.end());
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

