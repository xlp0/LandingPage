import { withNode } from './stdio-node.mjs';
import { checkMethodTable } from './preflight.mjs';

process.once('message', async ({ moduleUrl, paths, profile, baseline, output }) => {
  try {
    const suite = await import(moduleUrl);
    if (suite.meta.requires.includes('TKN_NODE_BIN')) {
      const rows = await withNode(paths.TKN_NODE_BIN, profile, 'workbench', (n) =>
        n.call('node.methods', {}),
      );
      checkMethodTable(rows, baseline);
    }
    const result = await suite.run({ paths, profile, baseline, output });
    process.stdout.write(JSON.stringify({ suite: suite.meta.name, ...result }) + '\n', () =>
      process.send({ result }),
    );
  } catch (error) {
    const diagnostic = error.stack + (error.cause ? '\n' + error.cause.stack : '');
    process.stderr.write(diagnostic + '\n', () => process.send({ error: diagnostic }));
  }
});
// Keep the worker as the group leader until the parent has counted and cleaned its children.
process.on('message', () => {});
