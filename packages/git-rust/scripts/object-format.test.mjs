import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const module = new WebAssembly.Module(readFileSync(new URL('../dist/git_rust.wasm', import.meta.url)));

test('portable invocations reopen SHA-256 and SHA-1 repositories with their stored format', () => {
  for (const [format, oid] of [
    ['sha256', '2cf8d83d9ee29543b34a87727421fdecb7e3f3a183d337639025de576db9ebb4'],
    ['sha1', 'ce013625030ba8dba906f756967f9e9ca394464a'],
  ]) {
    let entries = [];
    function run(args, stdin = '') {
      const { exports } = new WebAssembly.Instance(module, { git_host: {
        check_budget: () => 1,
        reserve_memory() {}, release_memory() {},
        grow_memory: pages => exports.memory.grow(pages),
      } });
      const input = Buffer.from(JSON.stringify({ cwd: '/repo', args, entries, stdin: Buffer.from(stdin).toString('hex') }));
      const ptr = exports.git_alloc(input.length);
      new Uint8Array(exports.memory.buffer, ptr, input.length).set(input);
      const output = exports.git_execute(ptr, input.length);
      const result = JSON.parse(Buffer.from(exports.memory.buffer, output, exports.git_output_len()).toString());
      exports.git_free(ptr, input.length);
      exports.git_clear_output();
      assert.equal(result.exitCode, 0, `${args}: ${result.stderr}`);
      entries = result.entries;
      return result.stdout;
    }
    run(['init', '-q', `--object-format=${format}`]);
    assert.equal(run(['rev-parse', '--show-object-format']), `${format}\n`);
    assert.equal(run(['hash-object', '-w', '--stdin'], 'hello\n'), `${oid}\n`);
    assert.equal(run(['cat-file', '-p', oid]), 'hello\n');
    run(['repack', '-a', '-d']);
    assert.equal(run(['cat-file', '-p', oid]), 'hello\n');
    run(['fsck']);
  }
});
