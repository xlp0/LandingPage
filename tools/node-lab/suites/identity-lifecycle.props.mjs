import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import fc from 'fast-check';
import { withNode } from '../lib/stdio-node.mjs';
import { checkCases } from '../lib/properties.mjs';

export const meta = { name: 'identity-lifecycle', requires: ['TKN_NODE_BIN'], min_tests: 200 };
export async function run({ paths, profile }) {
  return checkCases(
    meta,
    fc.record({ name: fc.uuid(), passphrase: fc.uuid(), wrong: fc.boolean() }),
    async ({ name, passphrase, wrong }) => {
      const left = await mkdtemp(join(profile, 'source-'));
      const right = await mkdtemp(join(profile, 'restore-'));
      try {
        const { bundle, did } = await withNode(paths.TKN_NODE_BIN, left, 'console', async (node) => {
          const created = await node.call('identity.create', { node_name: name });
          const exported = await node.call('identity.export_recovery', { passphrase });
          await assert.rejects(node.open(), (error) => typeof error.kind === 'string');
          if (wrong) {
            await assert.rejects(
              node.call('identity.verify_recovery', {
                bundle: exported.bundle,
                passphrase: passphrase + 'x',
              }),
              (error) => typeof error.kind === 'string',
            );
            await assert.rejects(node.open(), (error) => typeof error.kind === 'string');
          }
          const verified = await node.call('identity.verify_recovery', {
            bundle: exported.bundle,
            passphrase,
          });
          assert.equal(verified.verified, true);
          await node.open();
          return { ...created, bundle: exported.bundle };
        });
        await withNode(paths.TKN_NODE_BIN, right, 'console', async (node) => {
          const restored = await node.call('identity.restore', {
            bundle,
            passphrase,
            highest_known_epoch: 0,
          });
          assert.equal(restored.did, did);
          assert.ok(restored.epoch > 0);
          const exported = await node.call('identity.export_recovery', { passphrase });
          assert.equal(
            (await node.call('identity.verify_recovery', { bundle: exported.bundle, passphrase })).verified,
            true,
          );
          await node.open();
        });
      } finally {
        await rm(left, { recursive: true, force: true });
        await rm(right, { recursive: true, force: true });
      }
    },
  );
}
