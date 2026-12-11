// The packaging job supplies bundle.tar and binary-path.txt alongside the packaged resources.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { arch, release, version } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { digestFile } from '../lib/receipt.mjs';

const root = await realpath('package');
const binary = await realpath(resolve(root, (await readFile(join(root, 'binary-path.txt'), 'utf8')).trim()));
const rel = relative(root, binary);
assert.ok(rel && !rel.startsWith('..') && !isAbsolute(rel), 'packaged executable escaped the package');
const row = process.env.TKN_DEVICE_ROW;
const rows = {
  'desktop-linux-x64': ['linux', 'x64'],
  'desktop-linux-arm64': ['linux', 'arm64'],
  'desktop-windows-x64': ['win32', 'x64'],
  'desktop-macos-arm64': ['darwin', 'arm64'],
};
assert.deepEqual([process.platform, arch()], rows[row], 'D24 host OS or architecture');
if (process.platform === 'darwin') {
  const { execFileSync } = await import('node:child_process');
  assert.equal(
    execFileSync('sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim(),
    '26.6.2',
    'D24 macOS version',
  );
}
const out = resolve('device-results');
const cli = fileURLToPath(new URL('../run.mjs', import.meta.url));
const child = spawn(process.execPath, [cli, '--suite', 'native-first-run', '--out', out], {
  stdio: 'inherit',
  env: { ...process.env, TKN_APP_BINARY: binary },
});
const code = await new Promise((resolve, reject) => {
  child.once('error', reject);
  child.once('close', resolve);
});
assert.equal(code, 0, 'native lab failed');
await writeFile(
  join(out, 'observed.json'),
  JSON.stringify(
    {
      row_id: row,
      binary_sha256: await digestFile(binary),
      platform: process.platform,
      arch: arch(),
      os_version: version(),
      kernel_release: release(),
    },
    null,
    2,
  ) + '\n',
);
