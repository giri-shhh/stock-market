/** `npm run dev`: the API (server/index.mjs) and Vite together; Vite proxies data to the API. */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const run = (cmd, args) => spawn(cmd, args, { stdio: 'inherit' });
// `npm run dev:recorded` replays a recorded real session instead of the demo market.
const api = run(process.execPath, ['--env-file-if-exists=.env', 'server/index.mjs', ...process.argv.slice(2)]);
// Invoke Vite's JS entry with Node so Windows never needs to shell-parse npx.cmd
// (or quote paths such as `C:\\Program Files\\nodejs\\node.exe`).
const vite = resolve(dirname(require.resolve('vite')), '..', '..', 'bin', 'vite.js');
const web = run(process.execPath, [vite]);
const stop = () => { api.kill(); web.kill(); process.exit(); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
api.on('exit', code => { if (code) { console.error(`API exited (${code})`); web.kill(); process.exit(code); } });
web.on('exit', code => { api.kill(); process.exit(code ?? 0); });
