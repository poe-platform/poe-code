import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { run } from "./test-helpers.js";

const preamble = '#!/bin/sh\n# \\\nexec jq -f "$0" "$@"\n';

// jq 1.7.1 main.c skip_shebang removes exactly the guarded three-line prefix.
for (const { name, source, compiled } of [
  { name: "shell preamble", source: preamble + "1", compiled: "1" },
  { name: "source locations", source: preamble + "[$__loc__,\n$__loc__]", compiled: "[$__loc__,\n$__loc__]" },
  { name: "syntax diagnostics", source: preamble + "[\n)", compiled: "[\n)" },
  { name: "ordinary shebang", source: "#!/usr/bin/jq -f\n$__loc__" },
  { name: "missing shebang", source: '# comment\n# \\\nexec jq -f "$0" "$@"\n1' },
  { name: "missing first newline", source: "#!/bin/sh" },
  { name: "missing second comment", source: '#!/bin/sh\n \\\nexec jq -f "$0" "$@"\n1' },
  { name: "missing second newline", source: "#!/bin/sh\n# \\" },
  { name: "missing trailing backslash", source: '#!/bin/sh\n# \nexec jq -f "$0" "$@"\n1' },
  { name: "doubled trailing backslash", source: '#!/bin/sh\n# \\\\\nexec jq -f "$0" "$@"\n1' },
  { name: "missing third line", source: "#!/bin/sh\n# \\\n" },
  { name: "missing third newline", source: '#!/bin/sh\n# \\\nexec jq -f "$0" "$@"' },
  { name: "third line comment", source: "#!/bin/sh\n# \\\n# comment\n$__loc__" },
]) {
  test(`jq -f handles ${name} without opening preamble paths`, async t => {
    const backing = createMemoryFuseFileSystem();
    t.after(() => backing.destroy());
    await writeFuseFile(backing, "/p", new TextEncoder().encode(source));
    const opened: bigint[] = [];
    const closed: bigint[] = [];
    const result = await run(["-nc", "-f", "/p"], "", {}, { fs: {
      ...backing,
      async open(ino, ...rest) { opened.push((await backing.getattr(ino)).ino!); return backing.open(ino, ...rest); },
      async openSnapshot(ino, ...rest) { opened.push((await backing.getattr(ino)).ino!); return backing.openSnapshot!(ino, ...rest); },
      async release(ino, ...rest) { closed.push((await backing.getattr(ino)).ino!); return backing.release(ino, ...rest); },
    } });
    const expected = await run(["-nc", compiled ?? source]);
    assert.equal(result.exitCode, expected.exitCode, result.stderr);
    assert.equal(result.stdout, expected.stdout);
    assert.equal(result.stderr, expected.stderr);
    const program = await statFusePath(backing, "/p");
    assert.deepEqual(opened, [program.ino]);
    assert.deepEqual(closed, opened);
  });
}

test("jq -f limits original UTF-8 source bytes before skipping the preamble", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const source = new TextEncoder().encode('#!/bin/sh\n# é \\\nexec jq -f "$0" "$@"\n1');
  await writeFuseFile(fs, "/p", source);
  for (const maxSourceBytes of [source.length, source.length - 1]) {
    const result = await run(["-nc", "-f", "/p"], "", { limits: { maxSourceBytes } }, { fs });
    assert.equal(result.exitCode, maxSourceBytes === source.length ? 0 : 5, result.stderr);
    assert.equal(result.stdout, maxSourceBytes === source.length ? "1\n" : "");
    assert.ok(result.stderr.includes(maxSourceBytes === source.length ? "" : "maxSourceBytes"));
  }
});

test("jq -f keeps the skipped preamble in the aggregate module source budget", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const source = preamble + 'include "m"; value';
  const module = "def value: 42;";
  await writeFuseFile(fs, "/p", new TextEncoder().encode(source));
  await writeFuseFile(fs, "/m.jq", new TextEncoder().encode(module));
  const total = Buffer.byteLength(source + module);
  for (const maxSourceBytes of [total, total - 1]) {
    const result = await run(["-nc", "-L", "/", "-f", "/p"], "", { limits: { maxSourceBytes } }, { fs });
    assert.equal(result.exitCode, maxSourceBytes === total ? 0 : 5, result.stderr);
    assert.equal(result.stdout, maxSourceBytes === total ? "42\n" : "");
    assert.ok(result.stderr.includes(maxSourceBytes === total ? "" : "maxSourceBytes"));
  }
});

test("jq does not skip a shell preamble in an inline filter", async () => {
  const result = await run(["-nc", preamble + "1"]);
  assert.equal(result.exitCode, 3);
  assert.equal(result.stdout, "");
});

for (const cancel of [false, true]) {
  test(`jq -f owns reused preamble bytes and closes the program with cancellation ${cancel}`, async t => {
    const backing = createMemoryFuseFileSystem();
    t.after(() => backing.destroy());
    const source = new TextEncoder().encode(preamble + "1");
    await writeFuseFile(backing, "/p", source);
    const controller = new AbortController();
    const reason = new Error("stop reading preamble");
    const buffer = new Uint8Array(8);
    let offset = 0;
    let closed = 0;
    const result = run(["-nc", "-f", "/p"], "", {}, {
      signal: controller.signal,
      fs: {
        ...backing,
        async read() {
          buffer.fill(0x78);
          const chunk = source.subarray(offset, offset + 3);
          buffer.set(chunk, 2);
          offset += chunk.length;
          if (cancel && offset > 3) controller.abort(reason);
          return buffer.subarray(2, 2 + chunk.length);
        },
        async release(...args) { buffer.fill(0x78); closed++; return backing.release(...args); },
      },
    });
    if (cancel) await assert.rejects(result, error => error === reason);
    else {
      const output = await result;
      assert.equal(output.exitCode, 0, output.stderr);
      assert.equal(output.stdout, "1\n");
      assert.equal(output.stderr, "");
    }
    assert.equal(closed, 1);
  });
}
