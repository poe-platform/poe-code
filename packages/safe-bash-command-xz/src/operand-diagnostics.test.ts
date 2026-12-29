import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, resolveFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "safe-bash-contracts";
import { run } from "../tests/helpers.js";

// Recorded with XZ Utils 5.8.3; the archive contains "hello\n". Removing footer
// bytes preserves decoded output, returns status 1, and names the failed operand.
const archive = Buffer.from("/Td6WFoAAATm1rRGAgAhARYAAAB0L+WjAQAFaGVsbG8KAAAApWCX8ZT2/eAAAR4GwS+kHR+2830BAAAAAARZWg==", "base64");
const cases = [
  { operands: ["one.xz"], failed: ["one.xz"], copies: 1 },
  { operands: ["./one.xz"], failed: ["./one.xz"], copies: 1 },
  { operands: ["./space name.xz"], failed: ["./space name.xz"], copies: 1 },
  { operands: ["good.xz", "one.xz", "two.xz", "good.xz"], failed: ["one.xz", "two.xz"], copies: 4 },
  { operands: ["plain.xz", "good.xz"], failed: ["plain.xz"], copies: 1 },
];

for (const mode of ["-t", "-dc"]) {
  for (const quiet of [[], ["-q"], ["-qq"]]) {
    for (const { operands, failed, copies } of cases) {
      test(`xz ${[mode, ...quiet, ...operands].join(" ")} retains failed operand names`, async t => {
        const fs = createMemoryFuseFileSystem();
        t.after(() => fs.destroy());
        await mkdirFusePath(fs, "/work");
        await writeFuseFile(fs, "/work/good.xz", archive);
        await writeFuseFile(fs, "/work/one.xz", archive.subarray(0, -1));
        await writeFuseFile(fs, "/work/two.xz", archive.subarray(0, -2));
        await writeFuseFile(fs, "/work/space name.xz", archive.subarray(0, -1));
        await writeFuseFile(fs, "/work/plain.xz", Buffer.from("plain text\n"));

        const result = await run("xz", [mode, ...quiet, ...operands], undefined, { fs, cwd: "/work" });
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdout.toString(), mode === "-t" ? "" : "hello\n".repeat(copies));
        if (quiet.includes("-qq")) assert.equal(result.stderr, "");
        else {
          const lines = result.stderr.trimEnd().split("\n");
          assert.equal(lines.length, failed.length);
          for (const [index, operand] of failed.entries()) {
            assert.ok(lines[index]!.startsWith(`xz: ${operand}: `), result.stderr);
            assert.ok(lines[index]!.length > `xz: ${operand}: `.length);
          }
        }
      });
    }
  }

  test(`xz ${mode} read errors name the operand once and continue`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/denied.xz", archive);
    await writeFuseFile(fs, "/good.xz", archive);
    const denied = await resolveFusePath(fs, "/denied.xz");
    const result = await run("xz", [mode, "./denied.xz", "good.xz"], undefined, {
      fs: {
        ...fs,
        async open(...args) {
          if (args[0] === denied.ino) {
            throw new FsError("EACCES", { syscall: "open", path: "/denied.xz" });
          }
          return fs.open(...args);
        },
      },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, "xz: ./denied.xz: Permission denied\n");
    assert.equal(result.stdout.toString(), mode === "-t" ? "" : "hello\n");
  });

  test(`xz ${mode} retains operand names after a planning failure`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/bad.xz", archive.subarray(0, -1));
    await writeFuseFile(fs, "/good.xz", archive);
    const result = await run("xz", [mode, "missing.xz", "./bad.xz", "good.xz"], undefined, { fs });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /missing\.xz/);
    assert.match(result.stderr, /\nxz: \.\/bad\.xz: .+\n$/);
    assert.equal(result.stdout.toString(), mode === "-t" ? "" : "hello\nhello\n");
  });
}
