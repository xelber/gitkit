// Creates realistic throw-away repositories for tests.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test User', GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test User', GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CONFIG_NOSYSTEM: '1',
};

// Tests must not use the system git config: on macOS it saves logins in the Keychain.
process.env.GIT_CONFIG_NOSYSTEM = '1';

export function sh(cwd, ...args) {
  return execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

export function write(dir, file, content) {
  const p = path.join(dir, file);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}

export function tmpDir(prefix = 'gitkit-test-') {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

/** A repo with: 4 commits on main, a merged feature branch, an unmerged branch, a tag, a bare remote "origin". */
export function makeRepo(root = tmpDir(), name = 'project') {
  const remote = path.join(root, 'remote.git');
  const repo = path.join(root, name);
  fs.mkdirSync(repo, { recursive: true });
  sh(root, 'init', '-q', '--bare', '-b', 'main', remote);
  sh(repo, 'init', '-q', '-b', 'main');
  sh(repo, 'config', 'user.name', 'Test User');
  sh(repo, 'config', 'user.email', 'test@example.com');
  sh(repo, 'config', 'commit.gpgsign', 'false');
  write(repo, 'README.md', '# Project\n\nHello world\n');
  write(repo, 'src/app.js', 'function main() {\n  return 1;\n}\n\nmodule.exports = main;\n');
  sh(repo, 'add', '-A');
  sh(repo, 'commit', '-q', '-m', 'Initial commit');
  write(repo, 'src/util.js', 'exports.add = (a, b) => a + b;\n');
  sh(repo, 'add', '-A');
  sh(repo, 'commit', '-q', '-m', 'Add util module');
  sh(repo, 'tag', '-a', 'v0.1.0', '-m', 'First release');
  sh(repo, 'checkout', '-q', '-b', 'feature/login');
  write(repo, 'src/login.js', 'exports.login = () => true;\n');
  sh(repo, 'add', '-A');
  sh(repo, 'commit', '-q', '-m', 'Add login feature');
  sh(repo, 'checkout', '-q', 'main');
  write(repo, 'README.md', '# Project\n\nHello world\n\nMore docs.\n');
  sh(repo, 'commit', '-q', '-am', 'Update README');
  sh(repo, 'merge', '-q', '--no-ff', '-m', "Merge branch 'feature/login'", 'feature/login');
  sh(repo, 'checkout', '-q', '-b', 'experiment');
  write(repo, 'src/exp.js', 'exports.exp = 42;\n');
  sh(repo, 'add', '-A');
  sh(repo, 'commit', '-q', '-m', 'Experimental change');
  sh(repo, 'checkout', '-q', 'main');
  sh(repo, 'remote', 'add', 'origin', remote);
  sh(repo, 'push', '-q', '-u', 'origin', 'main');
  return { root, repo, remote };
}
