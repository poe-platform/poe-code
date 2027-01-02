import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell, standardCommands } from "../../src/index.js";
import { fixture, run } from "./helpers.js";
import { streamCommands } from "../../src/commands/streams.js";

// Recorded GNU coreutils 9.4 results: zero suffixes leave input untouched and
// skip operands/headers; +0 copies input. No native subprocess is needed here.
for (const flags of ["-n0", "-c0", "-n -0", "-c -0"]) {
  for (const input of ["pipe", "file"]) test(`tail ${flags} retains ${input} stdin`, async () => {
    const shell = new Shell({ fs: await fixture({ a: "abc" }), cwd: "/work" }).use(standardCommands());
    try {
      const script = input === "pipe" ? `printf abc | { tail ${flags}; cat; }` : `{ tail ${flags}; cat; } < a`;
      const result = await shell.exec(script);
      assert.equal(result.stdout, "abc");
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
    } finally { await shell.dispose(); }
  });
}

for (const args of [
  ["-n0", "missing"], ["-c0", "directory"],
  ["-v", "-n0", "a", "b"], ["-n1", "-n0", "-v", "a", "b"],
  ["-c1", "-n0", "missing"], ["-n1", "-c0", "missing"],
]) test(`tail skips operands and headers: ${args.join(" ")}`, async () => {
  const fs = await fixture({ a: "abc", b: "def" });
  await mkdirFusePath(fs, "/work/directory");
  const result = await run("tail", args, { fs, commands: streamCommands() });
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

for (const [args, stdout] of [
  [["-n+0"], "first\nlast\n"], [["-c+0"], "first\nlast\n"],
  [["-n0", "-n1"], "last\n"], [["-c0", "-c2"], "t\n"],
] as const) test(`tail keeps nonzero and from-start selection: ${args.join(" ")}`, async () => {
  const result = await run("tail", args, { stdin: "first\nlast\n", commands: streamCommands() });
  assert.equal(result.stdout, stdout);
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

for (const args of [["-n0", "--invalid"], ["-n0", "-c"], ["-c0", "-n"], ["-n0", "-n", "invalid"]]) {
  test(`tail validates options before zero-count return: ${args.join(" ")}`, async () => {
    const result = await run("tail", args, { commands: streamCommands() });
    assert.equal(result.stdout, "");
    assert.notEqual(result.stderr, "");
    assert.notEqual(result.exitCode, 0);
  });
}

test("tail -c owns the suffix of a reused oversized input chunk", async () => {
  const bytes = new Uint8Array(65536).fill(65);
  async function* input() {
    yield Uint8Array.of(66);
    yield bytes;
    bytes.fill(67);
    yield Uint8Array.of(68);
  }
  const result = await run("tail", ["-c", "4"], { commands: streamCommands(), stdin: input() });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "AAAD");
});
