// Puts the finished app inside the Python package and builds it: node python/build.mjs [folder]
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

const out = resolve(process.argv[2] ?? 'python/dist');
rmSync('python/wikeep/app', { recursive: true, force: true });
mkdirSync('python/wikeep/app', { recursive: true });
for (const f of ['dist', 'package.json', 'LICENSE', 'THIRD-PARTY-LICENSES.txt']) cpSync(f, `python/wikeep/app/${f}`, { recursive: true });
execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-m', 'pip', 'wheel', './python', '--no-deps', '--quiet', '--wheel-dir', out], { stdio: 'inherit' });
