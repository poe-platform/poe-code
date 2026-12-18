import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';

const module = new WebAssembly.Module(readFileSync(new URL('../dist/git_rust.wasm', import.meta.url)));
const entry = (path, data) => ({ path, kind: 'file', mode: 0o644, data: Buffer.from(data).toString('hex') });
const tiny = { cwd: '/', args: ['version'], entries: [entry('/x', 'x')] };
const refused = new Error('engine memory refused');
function engine(deny = Infinity, denyGrowth = false) {
  let calls = 0, live = 0, peak = 0, allocations = 0, releases = 0;
  const sizes = new Map();
  const { exports } = new WebAssembly.Instance(module, { git_host: {
    check_budget: () => 1,
    reserve_memory(size) {
      if (++calls === deny) throw refused;
      allocations++;
      sizes.set(size, (sizes.get(size) ?? 0) + 1);
      live += size;
      peak = Math.max(peak, live);
    },
    release_memory(size) {
      assert.ok(sizes.get(size) > 0, `release of admitted ${size} bytes`);
      sizes.set(size, sizes.get(size) - 1);
      live -= size;
      releases++;
    },
    grow_memory(pages) { if (denyGrowth) throw refused; return exports.memory.grow(pages); },
  } });
  return { exports, get live() { return live; }, get peak() { return peak; },
    get calls() { return calls; }, get allocations() { return allocations; }, get releases() { return releases; } };
}
function execute(state, request, retained = 0) {
  const input = Buffer.from(typeof request === 'string' ? request : JSON.stringify(request));
  const ptr = state.exports.git_alloc(input.length);
  new Uint8Array(state.exports.memory.buffer, ptr, input.length).set(input);
  const output = state.exports.git_execute(ptr, input.length);
  const result = JSON.parse(Buffer.from(state.exports.memory.buffer, output, state.exports.git_output_len()).toString());
  state.exports.git_free(ptr, input.length);
  assert.ok(state.live >= state.exports.git_output_len(), 'output remains admitted until cleared');
  state.exports.git_clear_output();
  assert.equal(state.live, retained, 'request and output storage retired');
  if (retained === 0) assert.equal(state.allocations, state.releases);
  return result;
}

test('refuse the first engine allocation after admitting the ABI input', () => {
  const state = engine(2);
  const input = Buffer.from(JSON.stringify(tiny));
  const ptr = state.exports.git_alloc(input.length);
  new Uint8Array(state.exports.memory.buffer, ptr, input.length).set(input);
  assert.equal(state.live, input.length);
  assert.throws(() => state.exports.git_execute(ptr, input.length), error => error === refused);
  assert.equal(state.allocations, 1, 'denied allocation never happens');
  assert.equal(state.live, input.length);
  // A trapped instance is discarded by its host, never re-entered.
});

test('JSON, decoded files and response storage remain admitted through their lifetimes', () => {
  const state = engine();
  const result = execute(state, tiny);
  assert.equal(result.exitCode, 0);
  assert.equal(result.entries[0].data, '78');
  assert.ok(state.peak > Buffer.byteLength(JSON.stringify(tiny)) + 5);
  assert.ok(state.calls > 10);
  assert.equal(execute(state, '{').exitCode, 128);
});

test('compact packed object decoding uses the same allocator and retires storage', () => {
  const header = Buffer.alloc(12);
  header.write('PACK'); header.writeUInt32BE(2, 4); header.writeUInt32BE(1, 8);
  const body = Buffer.concat([header, Buffer.from([0x31]), deflateSync(Buffer.from('x'))]);
  const pack = Buffer.concat([body, createHash('sha1').update(body).digest()]);
  const state = engine();
  const request = { cwd: '/repo', args: ['index-pack', '/repo/tiny.pack'], entries: [
    entry('/repo/.git/HEAD', 'ref: refs/heads/main\n'), entry('/repo/tiny.pack', pack),
  ] };
  const input = Buffer.from(JSON.stringify(request));
  const ptr = state.exports.git_alloc(input.length);
  new Uint8Array(state.exports.memory.buffer, ptr, input.length).set(input);
  state.exports.git_execute(ptr, input.length);
  state.exports.git_free(ptr, input.length);
  state.exports.git_clear_output();
  // Codec lookup tables are owned by the instance, not by an individual call.
  const retained = state.live;
  const result = execute(state, request, retained);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /^[a-f0-9]{40}\n$/);
});

test('linear memory growth is admitted before any new pages exist', () => {
  const state = engine(Infinity, true);
  const before = state.exports.memory.buffer.byteLength;
  assert.throws(() => state.exports.git_alloc(1), error => error === refused);
  assert.equal(state.exports.memory.buffer.byteLength, before);
});
