import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { withNode } from './lib/stdio-node.mjs';
import { preflight } from './lib/preflight.mjs';

try {
  const { values } = parseArgs({
    options: { profile: { type: 'string' }, body: { type: 'string' }, init: { type: 'boolean' } },
  });
  assert.ok(
    values.profile && Boolean(values.init) !== Boolean(values.body),
    'supply --profile and either --init or --body',
  );
  const { TKN_NODE_BIN } = preflight([{ requires: ['TKN_NODE_BIN'] }], process.env);
  const profile = resolve(values.profile);
  await mkdir(profile, { recursive: true, mode: 0o700 });
  const result = await withNode(TKN_NODE_BIN, profile, 'console', async (node) => {
    if (values.init) {
      const passphrase = process.env.TKN_SIGNER_PASSPHRASE;
      assert.ok(passphrase, 'set TKN_SIGNER_PASSPHRASE to protect the exported recovery bundle');
      const status = await node.call('identity.first_run_status', {});
      assert.ok(['none', 'created', 'exported'].includes(status.step), 'signer already provisioned');
      if (status.step === 'none') await node.call('identity.create', { node_name: 'Device receipt signer' });
      const { bundle } = await node.call('identity.export_recovery', { passphrase });
      await writeFile(join(profile, 'recovery.bundle'), bundle + '\n', { mode: 0o600 });
      await node.call('identity.verify_recovery', { passphrase, bundle });
      await node.open();
      return JSON.parse(Buffer.from(bundle, 'base64').toString('utf8')).root_did;
    }
    const body = JSON.parse(await readFile(values.body));
    await node.open();
    const { signature, signer_did } = await node.call('evidence.sign_receipt', { body });
    assert.equal(body.signer, signer_did);
    return JSON.stringify({ ...body, signature }, null, 2);
  });
  assert.ok(typeof result === 'string' && result.length, 'missing signer DID or signature');
  console.log(result);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
