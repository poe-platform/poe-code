import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

// Recorded GNU Bash 5.3 results; diagnostics omit the host's script/line prefix.
for (const [operand, exitCode, stdout, stderr] of [
  ["", 0, "0 NULL\n", ""],
  ["--", 0, "0 NULL\n", ""],
  ["0", 1, "", ""],
  ["bad", 2, "", "caller: bad: invalid number\ncaller: usage: caller [expr]\n"],
  ["-0", 2, "", "caller: -0: invalid option\ncaller: usage: caller [expr]\n"],
  ["0x0", 2, "", "caller: 0x0: invalid hex number\ncaller: usage: caller [expr]\n"],
] as const) {
  test(`caller in a script file preserves its unnamed terminal frame: ${operand || "no operand"}`, async context => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs });
    context.after(() => shell.dispose());
    await writeFuseFile(fs, "/plain.sh", Buffer.from('caller "$@"\n'));
    const result = await shell.exec(`bash /plain.sh ${operand}`);
    assert.equal(result.exitCode, exitCode);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, stderr);
  });
}

test("caller without command-string frames still fails silently before parsing operands", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  for (const operand of ["", "--", "0", "bad", "-0", "0x0"]) {
    for (const source of [`caller ${operand}`, `bash -c 'caller ${operand}'`]) {
      const result = await shell.exec(source);
      assert.equal(result.exitCode, 1, source);
      assert.equal(result.stdout, "", source);
      assert.equal(result.stderr, "", source);
    }
  }
});

test("caller preserves source and function frames and restores the script terminal frame", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs });
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/plain.sh", Buffer.from('caller "$@"\n'));
  await writeFuseFile(fs, "/nested.sh", Buffer.from('f() { caller 0; }\nf\nsource /plain.sh 0\ncaller\n'));
  for (const [source, exitCode, stdout] of [
    ["bash -c 'source /plain.sh'", 0, "1 NULL\n"],
    ["bash -c 'source /plain.sh --'", 0, "1 NULL\n"],
    ["bash -c 'source /plain.sh 0'", 1, ""],
    ["bash -c 'f() { caller; }; f'", 0, "1 NULL\n"],
    ["bash -c 'f() { caller 0; }; g() { f; }; g'", 0, "1 g bash\n"],
    ["bash /nested.sh", 0, "2 main /nested.sh\n3 main /nested.sh\n0 NULL\n"],
  ] as const) {
    const result = await shell.exec(source);
    assert.equal(result.exitCode, exitCode, source);
    assert.equal(result.stdout, stdout, source);
    assert.equal(result.stderr, "", source);
  }
});
