import assert from 'node:assert/strict';
import { mkdtemp, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import fc from 'fast-check';
import { withNode } from '../lib/stdio-node.mjs';
import { createVerified, refusal } from '../lib/identity.mjs';
import { checkCases } from '../lib/properties.mjs';
import { sha256 } from '../lib/canonical-json.mjs';

export const meta = { name: 'storage-budget', requires: ['TKN_NODE_BIN'], min_tests: 200 };

async function blobBytes(dir) {
  let total = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    assert.ok(entry.isFile() || entry.isDirectory(), 'unexpected object in blob storage');
    total += entry.isDirectory() ? await blobBytes(path) : (await stat(path)).size;
  }
  return total;
}
export async function mountTrial(node, folder) {
  const known = Buffer.from('PageSim mount fixture');
  await writeFile(join(folder, 'a.txt'), known, { flag: 'wx' });
  await writeFile(join(folder, 'b.txt'), 'second', { flag: 'wx' });
  const { mount_handle } = await node.call('mount.register_path', { path: folder });
  const list = { mount_handle, relative_dir: '', limit: 1 };
  const page = await node.call('mount.list', list);
  assert.equal(page.items.length, 1);
  assert.equal(typeof page.next_cursor, 'string');
  const second = await node.call('mount.list', { ...list, cursor: page.next_cursor });
  assert.equal(second.items.length, 1);
  assert.notDeepEqual(page.items, second.items);
  const request = { mount_handle, relative_path: 'a.txt' };
  const before = await node.call('card.list', { limit: 500 });
  const read = await node.call('mount.read', request);
  assert.equal(read.content, known.toString('base64'));
  assert.deepEqual(await node.call('card.list', { limit: 500 }), before);
  const stored = await node.call('card.put', { content: read.content });
  assert.equal(stored.hash, read.hash);
  await writeFile(join(folder, 'a.txt'), 'changed');
  await node.call('mount.revoke', { mount_handle });
  await refusal(node.call('mount.read', request), 'ScopeEscapeDenied');
  await refusal(node.call('mount.list', { ...list, cursor: page.next_cursor }), 'ScopeEscapeDenied');
  assert.equal((await node.call('card.get', { hash: stored.hash })).content, known.toString('base64'));
}
export async function run({ paths, profile, output }) {
  const bin = paths.TKN_NODE_BIN;
  const mount = await mkdtemp(join(output, 'mount-'));
  await withNode(bin, profile, 'console', async (node) => {
    await createVerified(node);
    await node.open();
    await mountTrial(node, mount);
  });
  const sequence = fc.record({
    payloads: fc.array(fc.uint8Array({ minLength: 1, maxLength: 48 }), { minLength: 3, maxLength: 6 }),
    commands: fc.array(fc.tuple(fc.constantFrom('put', 'pin', 'unpin', 'budget', 'evict'), fc.nat(255)), {
      minLength: 4,
      maxLength: 12,
    }),
  });
  return checkCases(meta, sequence, async ({ payloads, commands }, index) => {
    const root = await mkdtemp(join(output, 'vault-'));
    await withNode(
      bin,
      profile,
      'console',
      async (node) => {
        await node.open();
        const blobs = payloads.map((bytes, i) => Buffer.concat([Buffer.from([i]), bytes]));
        const hashes = blobs.map((bytes) => 'sha256:' + sha256(bytes));
        const pins = new Set(),
          known = new Set();
        const put = (i) => node.call('vault.put', { hash: hashes[i], content: blobs[i].toString('base64') });
        const observe = async () => {
          const status = await node.call('vault.status', {});
          const measured = await blobBytes(join(root, 'blobs'));
          assert.equal(measured, status.pinned_bytes + status.evictable_bytes);
          assert.ok(measured <= status.budget_bytes, 'vault exceeded budget');
          for (const i of pins)
            assert.equal(
              (await node.call('vault.get', { hash: hashes[i] })).content,
              blobs[i].toString('base64'),
            );
          return { measured, budget: status.budget_bytes };
        };
        // Start each sequence with positive and refusal controls regardless of its random suffix.
        await node.call('vault.set_budget', { budget_bytes: 0 });
        await refusal(put(0), 'BudgetExceeded');
        await node.call('vault.set_budget', { budget_bytes: 128 });
        await put(0);
        known.add(0);
        await node.call('vault.pin', { hash: hashes[0] });
        pins.add(0);
        let last = await observe();
        for (const [op, arg] of commands) {
          const i = arg % blobs.length;
          if (op === 'put') {
            try {
              await put(i);
              known.add(i);
            } catch (e) {
              assert.equal(e.kind, 'BudgetExceeded');
            }
          } else if (op === 'budget') {
            try {
              await node.call('vault.set_budget', { budget_bytes: arg });
            } catch (e) {
              assert.equal(e.kind, 'BudgetExceeded');
            }
          } else if (op === 'evict') {
            const status = await node.call('vault.status', {});
            if (arg > status.evictable_bytes) {
              await refusal(node.call('vault.evict_preview', { bytes_to_free: arg }), 'BudgetExceeded');
              last = await observe();
              continue;
            }
            const preview = await node.call('vault.evict_preview', { bytes_to_free: arg });
            assert.ok(preview.candidates.every((hash) => !pins.has(hashes.indexOf(hash))));
            await node.call('vault.evict', { preview_digest: preview.preview_digest });
            for (const hash of preview.candidates) known.delete(hashes.indexOf(hash));
          } else if (known.has(i)) {
            await node.call('vault.' + op, { hash: hashes[i] });
            if (op === 'pin') pins.add(i);
            else pins.delete(i);
          }
          last = await observe();
        }
        console.log(JSON.stringify({ case: index, ...last, pins: pins.size }));
      },
      root,
    );
  });
}
