// Builds the Lambda code folder aws/.build/ that template.yaml points at:  node aws/build.mjs
// Copies only what runs on Lambda (no tests, demo, data/ or .env) and installs the required npm packages
// without the optional PDF/DOCX loaders (they are large; the app falls back to its built-in readers).
import fs from 'node:fs/promises';
import path from 'node:path';
import { execSync } from 'node:child_process';

const root = path.join(import.meta.dirname, '..');
const out = path.join(import.meta.dirname, '.build');
const RUNTIME = ['auth.mjs', 'db.mjs', 'docx.mjs', 'files.mjs', 'invoke.mjs', 'lambda.mjs', 'llm.mjs', 'loaders.mjs', 'logic.mjs', 'pipeline.mjs', 'server.mjs', 'sigv4.mjs'];

await fs.rm(out, { recursive: true, force: true });
await fs.mkdir(out, { recursive: true });
for (const f of RUNTIME) await fs.copyFile(path.join(root, f), path.join(out, f));
await fs.cp(path.join(root, 'public'), path.join(out, 'public'), { recursive: true });

const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
const lambdaPkg = { name: pkg.name, version: pkg.version, private: true, type: 'module', dependencies: pkg.dependencies };
await fs.writeFile(path.join(out, 'package.json'), JSON.stringify(lambdaPkg, null, 2));
await fs.copyFile(path.join(root, 'package-lock.json'), path.join(out, 'package-lock.json')); // same versions as tested locally

if (!process.argv.includes('--no-install')) {
  execSync('npm install --omit=dev --omit=optional --no-audit --no-fund', { cwd: out, stdio: 'inherit' });
}

// Lambda allows 250 MB unzipped per function
let bytes = 0;
const walk = async (d) => { for (const e of await fs.readdir(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) await walk(p); else bytes += (await fs.stat(p)).size; } };
await walk(out);
console.log(`aws/.build ready: ${(bytes / 1e6).toFixed(1)} MB unzipped (Lambda limit 250 MB)`);
if (bytes > 250e6) { console.error('Too large for Lambda'); process.exit(1); }
