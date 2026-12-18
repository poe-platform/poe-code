import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import binaryen from 'binaryen';

const bytes = readFileSync(new URL('../dist/git_rust.wasm', import.meta.url));
const module = new WebAssembly.Module(bytes);
// Observe real engine phases without relying on elapsed time or allocating a
// JavaScript stack trace at each checkpoint. The production checks stay intact.
const observed = binaryen.readBinary(bytes);
observed.addFunctionImport('observe', 'test', 'observe', binaryen.i32, binaryen.none);
const phases = ['4json5parse', 'execute_git_cli_with_input', '17read_object_loose', '4json9stringify'];
const found = new Set();
let aliasImport;
for (let i = 0; i < observed.getNumFunctions(); i++) {
  const fn = observed.getFunctionByIndex(i), info = binaryen.getFunctionInfo(fn);
  if (!info.body && info.name.endsWith('8portable12check_budget')) aliasImport = info;
  const phase = phases.findIndex(name => info.name.endsWith(name));
  if (phase < 0 || !info.body) continue;
  found.add(phase);
  binaryen.Function.setBody(fn, observed.block(null, [
    observed.call('observe', [observed.i32.const(phase)], binaryen.none), info.body
  ], binaryen.getExpressionType(info.body)));
}
assert.equal(found.size, phases.length, 'all observed engine phases must exist');
// Observe the explicit alias guard separately from generic loop checkpoints.
assert.ok(aliasImport, 'alias dispatch must retain its owning-budget guard');
observed.removeFunction(aliasImport.name);
observed.addFunctionImport(aliasImport.name, 'test', 'alias', aliasImport.params, aliasImport.results);
const observedModule = new WebAssembly.Module(observed.emitBinary());
observed.dispose();
const entry = (path, text) => ({ path, kind: 'file', mode: 0o644, data: Buffer.from(text).toString('hex') });
const entries = [entry('/repo/.git/HEAD', 'ref: refs/heads/main\n'),
  entry('/repo/.git/config', '[alias]\n recent = log --oneline\n')];
function object(type, text) {
  const bytes = Buffer.from(`${type} ${Buffer.byteLength(text)}\0${text}`);
  const oid = createHash('sha1').update(bytes).digest('hex');
  entries.push(entry(`/repo/.git/objects/${oid.slice(0, 2)}/${oid.slice(2)}`, deflateSync(bytes)));
  return oid;
}
const tree = object('tree', '');
let parent;
for (const message of ['first', 'second', 'third']) {
  parent = object('commit', `tree ${tree}\n${parent ? `parent ${parent}\n` : ''}author Test <test@example.test> 1 +0000\ncommitter Test <test@example.test> 1 +0000\n\n${message}\n`);
}
entries.push(entry('/repo/.git/refs/heads/main', parent + '\n'));

function invoke(args, check = () => 1, observe) {
  let active = false;
  const { exports } = new WebAssembly.Instance(observe ? observedModule : module, { test: { observe, alias() { observe(4); return 1; } }, git_host: {
    reserve_memory() {}, release_memory() {},
    grow_memory(pages) { return exports.memory.grow(pages); },
    check_budget() {
      return active ? check() : 1;
    }
  } });
  const input = Buffer.from(JSON.stringify({cwd: '/repo', args, entries}));
  const ptr = exports.git_alloc(input.length);
  new Uint8Array(exports.memory.buffer, ptr, input.length).set(input);
  active = true;
  // Traps discard the instance and all of its private allocations, including
  // interrupted parser/command state. Never re-enter it to free an input buffer.
  const out = exports.git_execute(ptr, input.length);
  active = false;
  const result = JSON.parse(Buffer.from(exports.memory.buffer, out, exports.git_output_len()).toString());
  exports.git_free(ptr, input.length);
  exports.git_clear_output();
  assert.equal(exports.git_output_len(), 0);
  return result;
}

test('portable ABI refuses work immediately and a fresh invocation succeeds', () => {
  let calls = 0;
  assert.throws(() => invoke(['log', '--oneline'], () => ++calls < 2 ? 1 : 0), WebAssembly.RuntimeError);
  assert.equal(calls, 2);
  const result = invoke(['log', '--oneline']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.trim().split('\n').length, 3);
});

for (const [phase, allowed] of [[0, 2], [1, 2], [2, 1], [3, 2], [4, 2]]) {
  test(`refusal in ${phases[phase] ?? 'alias expansion'} stops all later work and publication`, () => {
    let current = -1, steps = 0, checks = 0, refusedAt = 0;
    const seen = [];
    assert.throws(() => invoke(['recent'], () => {
      checks++;
      // Object checkpoints count completed object visits; other phases stop
      // inside their work, after admitting entry and the first loop/call.
      if (current === phase && (phase === 2 ? steps > allowed : ++steps > allowed)) {
        refusedAt = checks;
        return 0;
      }
      return 1;
    }, next => {
      current = next;
      seen.push(next);
      if (phase === 2 && next === phase) steps++;
    }), WebAssembly.RuntimeError);
    assert.ok(refusedAt > 0);
    assert.equal(checks, refusedAt, 'no checkpoint or output work follows refusal');
    if (phase === 2) assert.equal(seen.filter(item => item === 2).length, 2, 'third object is never visited');
    if (phase !== 3) assert.ok(!seen.includes(3), 'response encoding never starts');
    const result = invoke(['recent']);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.trim().split('\n').length, 3);
  });
}
