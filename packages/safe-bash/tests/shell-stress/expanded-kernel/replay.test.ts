import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const corpus = JSON.parse(await readFile(new URL('./corpus.json', import.meta.url), 'utf8'));
const nativePath = 'benchmarks/reports/expanded-20260827/native-corrected/native.json';
const nativeBytes = await readFile(new URL(`../../../${nativePath}`, import.meta.url));

function assertNativeOracle(bytes: Buffer, cases = corpus.cases) {
  assert.equal(createHash('sha256').update(bytes).digest('hex'), corpus.provenance[nativePath].sha256);
  assert.equal(createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'), corpus.provenance[nativePath].gitBlob);
  const native = JSON.parse(bytes.toString());
  for (const entry of cases) {
    assert.deepEqual(entry.specimen, native.recipes.find((specimen: { id: string }) => specimen.id === entry.specimen.id));
    assert.deepEqual(entry.expected, native.observations.find((observation: { id: string }) => observation.id === entry.specimen.id));
  }
}

test('oracle expectations and fixtures equal the immutable benchmark commit', () => {
  assertNativeOracle(nativeBytes);
});
test('native oracle rejects changed bytes before parsing', t => {
  const changed = Buffer.from(nativeBytes);
  changed[0] = 0;
  const parse = t.mock.method(JSON, 'parse');
  for (const bytes of [changed, nativeBytes.subarray(1), Buffer.concat([nativeBytes, Buffer.from('\n')])]) {
    assert.throws(() => assertNativeOracle(bytes), { code: 'ERR_ASSERTION', expected: corpus.provenance[nativePath].sha256 });
  }
  assert.equal(parse.mock.callCount(), 0);
});
test('native oracle rejects changed recipes and expectations', () => {
  const recipes = structuredClone(corpus.cases);
  recipes[0].specimen.script += '\nprintf tampered';
  assert.throws(() => assertNativeOracle(nativeBytes, recipes), { code: 'ERR_ASSERTION' });
  const expectations = structuredClone(corpus.cases);
  expectations[0].expected.exitCode = 123;
  assert.throws(() => assertNativeOracle(nativeBytes, expectations), { code: 'ERR_ASSERTION' });
});
test('all seven frozen recipes remain complete and byte-identical', () => {
  assert.deepEqual(corpus.cases.map((entry: { specimen: { id: string } }) => entry.specimen.id), ['type', 'executable-file', 'env-shebang', 'source', 'dot', 'eval', 'parameter'].map(name => `kernel/${name}/${name}`));
  for (const entry of corpus.cases) {
    assert.equal(createHash('sha256').update(JSON.stringify(entry.specimen)).digest('hex'), entry.expected.recipeHash);
    assert.deepEqual(entry.expected, entry.frozen.expected);
    assert.equal(entry.frozen['virtual-bash'].status, 'fail');
    assert.equal(entry.frozen['just-bash'].status, 'pass');
  }
});
test('execution and comparison helpers are unmodified frozen harness copies', async () => {
  for (const name of ['common', 'engine']) {
    const bytes = await readFile(new URL(`./frozen/${name}.mjs`, import.meta.url));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), corpus.provenance[`benchmarks/expanded/${name}.mjs`].sha256);
  }
});
test('fixture validation works without Git or repository history', () => {
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: '', GIT_DIR: '/dev/null', GIT_NO_REPLACE_OBJECTS: '1', TSX_DISABLE_CACHE: '1' };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [
    '--import', 'tsx', '--test', '--test-reporter=tap', '--test-name-pattern=oracle expectations', fileURLToPath(import.meta.url),
  ], {
    env,
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(result.stdout.includes('ok 1 - oracle expectations and fixtures equal the immutable benchmark commit'), result.stdout);
});
