import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

export async function createVerified(node, nodeName = 'lab') {
  const passphrase = randomBytes(24).toString('base64url');
  const { did } = await node.call('identity.create', { node_name: nodeName });
  const exported = await node.call('identity.export_recovery', { passphrase });
  const { bundle } = exported;
  const verified = await node.call('identity.verify_recovery', { bundle, passphrase });
  assert.equal(verified.verified, true);
  return { did, bundle, passphrase };
}
export async function refusal(operation, kind) {
  await assert.rejects(operation, (error) => error.kind === kind);
}
