#!/usr/bin/env node
// GitKit launcher: starts the local web server and (optionally) opens the browser.
import { createApp } from '../server/app.js';
import { Store } from '../server/store.js';
import { spawn } from 'node:child_process';

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
if (args.includes('--help') || args.includes('-h')) {
  console.log(`GitKit - web-based Git client

Usage: gitkit [--port 7420] [--host 127.0.0.1] [--data ~/.gitkit] [--open]

Options:
  --port   Port to listen on (default 7420, or $PORT)
  --host   Interface to bind (default 127.0.0.1). Keep it local: GitKit runs git on this machine.
  --data   Folder for bookmarks and settings (default ~/.gitkit, or $GITKIT_HOME)
  --open   Open the browser after start`);
  process.exit(0);
}
const port = Number(flag('--port') || process.env.PORT || 7420);
const host = flag('--host') || process.env.HOST || '127.0.0.1';
const store = new Store(flag('--data') || process.env.GITKIT_HOME || undefined);
const extraHosts = (process.env.GITKIT_ALLOWED_HOSTS || '').split(',').filter(Boolean);
const app = createApp({ store, allowedHosts: host !== '127.0.0.1' && host !== 'localhost' ? [host, ...extraHosts] : extraHosts });

const server = app.listen(port, host, (err) => {
  if (err) return; // Express 5 passes listen errors here too; the 'error' handler reports them.
  const url = `http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`;
  console.log(`GitKit is running at ${url}`);
  if (args.includes('--open')) {
    const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
    const a = process.platform === 'win32' ? ['/c', 'start', url] : [url];
    spawn(cmd, a, { stdio: 'ignore', detached: true }).unref();
  }
});
server.on('error', (e) => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${port} is in use. Use --port to choose another port.` : e.message);
  process.exit(1);
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close(() => process.exit(0)));
