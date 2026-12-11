import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sha256 } from '../lib/canonical-json.mjs';
import { checkMethodTable } from '../lib/preflight.mjs';
import { startCensus } from '../lib/socket-census.mjs';
import { restoreOrCreate } from './first-run.native.mjs';
import { gateway, launch, selectWindow } from './wdio.conf.mjs';

export const meta = {
  name: 'native-storage',
  requires: ['TKN_APP_BINARY', 'TKN_TEST_PICK_PATH'],
  min_tests: 5,
};
export async function run({ paths, profile, output, baseline }) {
  const { TKN_APP_BINARY: binary, TKN_TEST_PICK_PATH: directory } = paths;
  const app = await launch(binary, profile, output, directory),
    browser = app.browser;
  const census = startCensus(binary, join(output, 'sockets.jsonl'));
  let tests = 0,
    sockets;
  try {
    await selectWindow(browser, 'console');
    checkMethodTable(await gateway(browser, 'node.methods'), baseline);
    await restoreOrCreate(browser, undefined, randomBytes(24).toString('base64url'));
    await selectWindow(browser, 'console');
    async function click(text) {
      const el = await browser.$('button=' + text);
      await el.waitForClickable();
      await el.click();
    }
    await click('Choose a vault folder');
    await click('Use selected vault folder');
    await browser.waitUntil(async () => {
      try {
        return (await gateway(browser, 'vault.status')).budget_bytes === 0;
      } catch {
        return false;
      }
    });
    tests++;
    const budget = await browser.$('input[name=bytes][min="0"]');
    await budget.setValue('1024');
    await click('Set budget');
    await browser.waitUntil(async () => (await gateway(browser, 'vault.status')).budget_bytes === 1024);
    tests++;
    const bytes = Buffer.from('PageSim native storage fixture'),
      hash = 'sha256:' + sha256(bytes);
    await gateway(browser, 'vault.put', { hash, content: bytes.toString('base64') });
    await (await browser.$('input[name=hash]')).setValue(hash);
    await click('Pin card');
    await browser.waitUntil(
      async () => (await gateway(browser, 'vault.status')).pinned_bytes === bytes.length,
    );
    assert.equal((await gateway(browser, 'vault.get', { hash })).content, bytes.toString('base64'));
    tests++;
    await writeFile(join(directory, 'fixture.txt'), bytes, { flag: 'wx' });
    await click('Choose a read-only folder');
    await click('Register selected folder');
    let handle;
    await browser.waitUntil(async () => {
      const { items } = await gateway(browser, 'mount.list');
      handle = items[0]?.mount_handle;
      return !!handle;
    });
    const request = { mount_handle: handle, relative_path: 'fixture.txt' };
    assert.equal((await gateway(browser, 'mount.read', request)).content, bytes.toString('base64'));
    tests++;
    await click('Revoke folder access');
    await browser.waitUntil(async () => (await gateway(browser, 'mount.list')).items.length === 0);
    await assert.rejects(gateway(browser, 'mount.read', request), /ScopeEscapeDenied/);
    tests++;
    census.sample();
    sockets = census.finish();
  } finally {
    census.stop();
    await app.close();
  }
  return { tests, skips: 0, sockets };
}
