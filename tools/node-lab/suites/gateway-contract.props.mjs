import assert from 'node:assert/strict';
import fc from 'fast-check';
import { createVerified, refusal } from '../lib/identity.mjs';
import { sha256 } from '../lib/canonical-json.mjs';
import { StdioNode, withNode } from '../lib/stdio-node.mjs';
import { checkCases } from '../lib/properties.mjs';

export const meta = { name: 'gateway-contract', requires: ['TKN_NODE_BIN'], min_tests: 200 };
const required = [
  'card.put',
  'card.get',
  'handle.bind',
  'handle.resolve',
  'handle.history',
  'node.diagnose_stream',
  'InvalidParams',
  'UnknownMethod',
  'CapabilityDenied',
  'WriterLeaseHeld',
];

function digest(bytes) {
  return 'sha256:' + sha256(bytes);
}

async function rowCount(node) {
  let count = 0;
  let cursor;
  const seen = new Set();
  do {
    const page = await node.call('card.list', { limit: 500, ...(cursor ? { cursor } : {}) });
    count += page.items.length;
    cursor = page.next_cursor;
    assert.ok(!cursor || !seen.has(cursor), 'repeated card.list cursor');
    seen.add(cursor);
  } while (cursor);
  return count;
}

async function writerRefused(bin, profile) {
  const second = new StdioNode(bin, profile, 'workbench');
  try {
    await assert.rejects(
      second.call('node.status', {}),
      (error) => error.kind === 'WriterLeaseHeld' || /WriterLeaseHeld/.test(error.message),
    );
  } finally {
    try {
      await second.close();
    } catch (error) {
      assert.match(error.message, /WriterLeaseHeld/);
    }
  }
}

async function streams(node) {
  const observed = [];
  let ack;
  const first = node.start('node.diagnose_stream', { count: 8, interval_ms: 20 }, (e) => {
    observed.push(['first', e.seq, e.kind]);
    if (e.seq === 2) ack = node.start('stream.cancel', { id: first.id }).reply;
  });
  const second = node.start('node.diagnose_stream', { count: 8, interval_ms: 20 }, (e) =>
    observed.push(['second', e.seq, e.kind]),
  );
  const [normal] = await Promise.all([second.reply, refusal(first.reply, 'Cancelled')]);
  assert.equal(normal.count, 8);
  assert.equal((await ack).cancelled, true);
  const sequence = (tag, n) => Array.from({ length: n }, (_, i) => [tag, i, 'data']);
  assert.deepEqual(
    observed.filter(([tag]) => tag === 'first'),
    sequence('first', 3),
  );
  assert.deepEqual(
    observed.filter(([tag]) => tag === 'second'),
    sequence('second', 8),
  );
  assert.ok(
    observed.findIndex(([tag]) => tag === 'second') <
      observed.findIndex(([tag, seq]) => tag === 'first' && seq === 2),
    'streams did not interleave',
  );
}

export async function run({ paths, profile }) {
  const bin = paths.TKN_NODE_BIN;
  const distribution = Object.fromEntries(required.map((key) => [key, 0]));
  const count = (key) => {
    distribution[key]++;
  };
  await withNode(bin, profile, 'console', (node) => createVerified(node));
  const result = await checkCases(
    meta,
    fc.tuple(fc.uint8Array({ maxLength: 192 }), fc.uint8Array({ maxLength: 192 })),
    async ([one, two], i) => {
      const a = Buffer.concat([Buffer.from([0]), one]),
        b = Buffer.concat([Buffer.from([1]), two]);
      const handle = 'urn:mcard:mcard:content:lab-' + i;
      const refs = [digest(a), digest(b)];
      console.log(JSON.stringify({ case: i, handle, refs }));
      await withNode(bin, profile, 'workbench', async (node) => {
        await node.open();
        for (const bytes of [a, b]) {
          const put = await node.call('card.put', { content: bytes.toString('base64') });
          assert.equal(put.hash, digest(bytes));
          count('card.put');
          const bound = await node.call('handle.bind', { handle, hash: put.hash });
          assert.equal(bound.hash, put.hash);
          count('handle.bind');
        }
        const rows = await rowCount(node);
        await refusal(
          node.call('card.put', {
            content: Buffer.concat([Buffer.from([2]), one]).toString('base64'),
            declared_hash: refs[0],
          }),
          'InvalidParams',
        );
        assert.equal(await rowCount(node), rows);
        count('InvalidParams');
        await refusal(node.call('lab.unknown', {}), 'UnknownMethod');
        count('UnknownMethod');
        await refusal(node.call('module.list', {}), 'CapabilityDenied');
        count('CapabilityDenied');
        await writerRefused(bin, profile);
        count('WriterLeaseHeld');
      });
      await withNode(bin, profile, 'workbench', async (node) => {
        await node.open();
        assert.equal((await node.call('handle.resolve', { handle })).hash, refs[1]);
        count('handle.resolve');
        for (const [n, bytes] of [a, b].entries()) {
          const read = await node.call('card.get', { hash: refs[n] });
          assert.equal(read.content, bytes.toString('base64'));
          assert.equal(digest(Buffer.from(read.content, 'base64')), refs[n]);
          count('card.get');
        }
        const initial = await node.call('handle.history', { handle });
        assert.deepEqual(initial.items, [refs[0]]);
        // Rebinding the current B to itself is the negative control for the B-to-A transition.
        await node.call('handle.bind', { handle, hash: refs[1] });
        assert.deepEqual(await node.call('handle.history', { handle }), initial);
        assert.notEqual((await node.call('handle.resolve', { handle })).hash, refs[0]);
        await node.call('handle.bind', { handle, hash: refs[0] });
        assert.equal((await node.call('handle.resolve', { handle })).hash, refs[0]);
        const before = await node.call('handle.history', { handle });
        assert.deepEqual(before.items, refs);
        count('handle.history');
        await streams(node);
        count('node.diagnose_stream');
        assert.deepEqual(await node.call('handle.history', { handle }), before);
      });
    },
  );
  for (const key of required) assert.ok(distribution[key] > 0, key);
  return { ...result, distribution };
}
