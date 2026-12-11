import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkMethodTable, checkOutcome, preflight } from '../../tools/node-lab/lib/preflight.mjs';

const suite = { name: 'native-first-run', requires: ['TKN_APP_BINARY'], min_tests: 1 };
test('preflight refuses an unset or empty binary', () => {
  assert.throws(() => preflight([suite], {}), /unset.*TKN_APP_BINARY/);
  assert.throws(() => preflight([suite], { TKN_APP_BINARY: '  ' }), /empty.*TKN_APP_BINARY/);
});
test('preflight refuses a missing binary and resolves an existing path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'node-lab-preflight-'));
  try {
    assert.throws(
      () => preflight([suite], { TKN_APP_BINARY: join(dir, 'absent') }),
      /missing.*TKN_APP_BINARY/,
    );
    const app = join(dir, 'fixture');
    writeFileSync(app, '');
    assert.equal(preflight([suite], { TKN_APP_BINARY: app }).TKN_APP_BINARY, app);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test('method table drift fails before the suite', () => {
  assert.throws(
    () => checkMethodTable([{ name: 'changed' }], { rows: [], rows_sha256: '0'.repeat(64) }),
    /method.table/,
  );
});
test('skipped tests, a low test count and surviving processes each fail', () => {
  for (const [out, reason] of [
    [{ tests: 1, skips: 1, survivors: [] }, /skip/],
    [{ tests: 0, skips: 0, survivors: [] }, /minimum/],
    [{ tests: 1, skips: 0, survivors: [123] }, /surviv/],
  ]) {
    assert.throws(() => checkOutcome(suite, out), reason);
  }
  checkOutcome(suite, { tests: 1, skips: 0, survivors: [] });
});
