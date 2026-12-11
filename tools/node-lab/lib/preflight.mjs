import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { canonicalJson, sha256 } from './canonical-json.mjs';

export function preflight(suites, environment) {
  const paths = {};
  for (const name of new Set(suites.flatMap((suite) => suite.requires))) {
    if (!(name in environment)) throw new Error('unset prerequisite ' + name);
    if (!environment[name]?.trim()) throw new Error('empty prerequisite ' + name);
    const path = resolve(environment[name]);
    const entry = statSync(path, { throwIfNoEntry: false });
    if (name === 'TKN_TEST_PICK_PATH') {
      if (!entry?.isDirectory()) throw new Error('missing test picker directory at ' + path);
    } else if (!entry?.isFile()) throw new Error('missing binary for ' + name + ' at ' + path);
    paths[name] = path;
  }
  return paths;
}
export function checkMethodTable(rows, baseline) {
  if (
    !Array.isArray(rows) ||
    canonicalJson(rows) !== canonicalJson(baseline.rows) ||
    sha256(canonicalJson(rows)) !== baseline.rows_sha256
  )
    throw new Error('method-table rows or digest differ from baseline');
}
export function checkOutcome(suite, outcome) {
  if (outcome.skips !== 0) throw new Error(suite.name + ' reported skips');
  if (!Number.isSafeInteger(outcome.tests) || outcome.tests < suite.min_tests)
    throw new Error(suite.name + ' below minimum test count');
  if (!Array.isArray(outcome.survivors) || outcome.survivors.length)
    throw new Error(suite.name + ' has surviving processes');
}
