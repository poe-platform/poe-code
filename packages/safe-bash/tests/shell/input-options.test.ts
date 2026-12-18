import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

// Recorded with noninteractive GNU Bash 5.2 (say = echo, pass = cat).
// -c ignores onecmd; stdin and files do not.
for (const [source, stdout, stderr] of [
  ['set -v\n# tab\tand carriage return\r\n:', '', '# tab\tand carriage return\r\n:\n'],
  ['set -v; say same\nsay "$USER"\nset +v\nsay last', 'same\nguest\nlast\n', 'say "$USER"\nset +v\n'],
  ['set -o verbose\n# comment\n\nsay end', 'end\n', '# comment\n\nsay end\n'],
  ['set -v\nsay café', 'café\n', 'say café\n'],
  ['set -v\nfor x in a b; do\n say "$x"\ndone\n', 'a\nb\n', 'for x in a b; do\n say "$x"\ndone\n'],
  ["set -v\npass <<'EOF'\n$USER\nEOF\n", '$USER\n', "pass <<'EOF'\n$USER\nEOF\n"],
  ["set -v\neval 'say evaluated'\nsay $(say substituted)", 'evaluated\nsubstituted\n', "eval 'say evaluated'\nsay evaluated\nsay $(say substituted)\n"],
  ['set -v\nsay hidden 2>/diagnostic\nset +v', 'hidden\n', 'say hidden 2>/diagnostic\nset +v\n'],
  ['set -vx\nsay traced\nset +vx', 'traced\n', 'say traced\n+ say traced\nset +vx\n+ set +vx\n'],
] as const) {
  test(`verbose echoes input before expansion: ${source}`, async context => {
    const { shell } = setup({ env: { USER: 'guest' } });
    context.after(() => shell.dispose());
    for (let run = 0; run < 2; run++) {
      const result = await shell.exec(source);
      assert.deepEqual([result.stdout, result.stderr, result.exitCode], [stdout, stderr, 0]);
    }
  });
}

for (const [source, stdout, exitCode] of [
  ['set -t\nsay skipped >after', '', 0],
  ['set -o onecmd; say same; false\nsay skipped >after', 'same\n', 1],
  ['set -t; set +t\nsay next', 'next\n', 0],
  ['set -t; for x in a b; do\nsay "$x"\ndone\nsay skipped >after', 'a\nb\n', 0],
  ["set -t; eval 'say inner\nsay next'; say outer\nsay skipped >after", 'inner\nnext\nouter\n', 0],
  ['set -t; false\n)', '', 1],
] as const) {
  test(`onecmd stops after the complete input unit: ${source}`, async context => {
    const { shell, fs } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec('bash -s', { stdin: source });
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [stdout, '', exitCode]);
    assert.deepEqual(await readFuseDirectory(fs, '/'), []);
  });
}

test('onecmd and verbose apply to SDK source and script files', async context => {
  const { shell, fs } = setup();
  context.after(() => shell.dispose());
  const source = 'set -v\nset -t; say once; false\nsay skipped >after';
  await writeFuseFile(fs, '/script', new TextEncoder().encode(source));
  for (const command of [source, 'bash /script']) {
    const result = await shell.exec(command);
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], ['once\n', 'set -t; say once; false\n', 1]);
  }
  assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)), ['script']);
});

test('interpreter input flags include blank units and preserve command-string behavior', async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  for (const source of ['\nsay skipped', '# comment\nsay skipped']) {
    const result = await shell.exec('bash -tv', { stdin: source });
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], ['', source.slice(0, source.indexOf('\n') + 1), 0]);
  }
  const result = await shell.exec("bash -tvc 'say first\nsay second'");
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ['first\nsecond\n', 'say first\nsay second\n', 0]);
});

test('verbose reads sourced input but onecmd does not truncate it', async context => {
  const { shell, fs } = setup();
  context.after(() => shell.dispose());
  await writeFuseFile(fs, '/helper', new TextEncoder().encode('say first\nsay second'));
  const result = await shell.exec('set -vt; . /helper; say outer\nsay skipped');
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ['first\nsecond\nouter\n', 'say first\nsay second\n', 0]);
});

test('verbose echoes a syntax-error line before its diagnostic', async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec('set -v\n)\nsay unread');
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, '');
  assert.ok(result.stderr.startsWith(')\n'));
  assert.ok(!result.stderr.includes('say unread'));
});

test('verbose input consumes the existing output allowance', async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  await assert.rejects(shell.exec('set -v\n# verbose output\n:', { limits: { maxOutputBytes: 4 } }),
    error => error instanceof ShellLimitError && error.limit === 'maxOutputBytes');
});

test('verbose preserves byte-valued eval source', async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(String.raw`set -v; eval $': #\xff'`);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.stderrBytes, Uint8Array.of(58, 32, 35, 255, 10));
});

test('verbose cancellation preserves the abort reason and prevents command effects', async context => {
  const { shell, fs } = setup();
  context.after(() => shell.dispose());
  const controller = new AbortController();
  const reason = new Error('verbose output cancelled');
  const chunks: Uint8Array[] = [];
  await assert.rejects(shell.exec('set -v\nsay skipped >after', {
    signal: controller.signal,
    stderr: { async write(bytes) {
      chunks.push(bytes.slice());
      controller.abort(reason);
    } },
  }), error => error === reason);
  assert.deepEqual(chunks, [new TextEncoder().encode('say skipped >after')]);
  assert.deepEqual(await readFuseDirectory(fs, '/'), []);
});
