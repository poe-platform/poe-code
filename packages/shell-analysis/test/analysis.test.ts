import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeShell } from '../src/index.js';

test('inventories pipelines, substitutions and redirects without executing them', async () => {
  const result = await analyzeShell('VERSION=$(git describe --tags)\ncurl "$URL" | jq ".items[]"\ndiff <(sort old) <(sort new)', { filename: 'build.sh', availableCommands: ['git', 'curl', 'jq', 'sort'] });
  assert.deepEqual(result.tools, ['curl', 'diff', 'git', 'jq', 'sort']);
  assert.deepEqual(result.missing, ['diff']);
  assert.equal(result.calls.find(call => call.name === 'curl')?.location.line, 2);
  assert.equal(result.calls[0].location.file, 'build.sh');
  assert.equal(result.calls.filter(call => call.name === 'sort').length, 2);
});

test('unwraps known launchers and literal shell programs', async () => {
  const result = await analyzeShell("env MODE=test timeout 2 bash -c 'curl example | jq .'");
  assert.deepEqual(result.tools, ['bash', 'curl', 'env', 'jq', 'timeout']);
  assert.deepEqual(result.issues, []);
});

test('keeps dynamic calls and code explicit', async () => {
  const result = await analyzeShell('"$TOOL" input; eval "$CODE"; source "$LIB"');
  assert.equal(result.calls[0].name, null);
  assert.deepEqual(result.issues.map(issue => issue.code), ['dynamic-command', 'dynamic-code', 'external-script']);
  assert.equal(result.complete, false);
});

test('resolves straight-line constants and follows supplied source files', async () => {
  const result = await analyzeShell('tool=jq; "$tool" .; source ./lib.sh; build', { filename: '/app/main.sh', cwd: '/app', files: { '/app/lib.sh': 'build() { curl example; }' } });
  assert.deepEqual(result.tools, ['curl', 'jq']);
  assert.equal(result.calls.find(call => call.name === 'build')?.kind, 'function');
  assert.equal(result.calls.find(call => call.name === 'curl')?.location.file, '/app/lib.sh');
});

test('retains availability probes and branch context', async () => {
  const result = await analyzeShell('if command -v rg; then rg pattern .; else grep -R pattern .; fi', { availableCommands: ['grep'] });
  assert.equal(result.calls.find(call => call.name === 'rg')?.kind, 'probe');
  assert.equal(result.calls.filter(call => call.name === 'rg').length, 2);
  assert.deepEqual(result.missing, ['rg']);
  assert.ok(result.calls.find(call => call.name === 'grep')?.context.length);
});

test('reports parse recovery and continues collecting known calls', async () => {
  const result = await analyzeShell('curl example; if');
  assert.ok(result.issues.some(issue => issue.code === 'parse-error'));
  assert.ok(result.tools.includes('curl'));
  assert.equal(result.complete, false);
});
