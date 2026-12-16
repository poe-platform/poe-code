import { linkFusePath, readFuseDirectory, readlinkFusePath, statFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { contents, filesystem, replacement, run } from "./helpers.test.js";

test("help states the version-control and linked-file sandbox boundaries", async () => {
  const result = await run("patch", ["--help"]);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.ok(result.stdout.includes("--get=0, -g0"));
  assert.ok(result.stdout.includes("RCS, SCCS, Perforce, and ClearCase acquisition is unsupported"));
  assert.ok(result.stdout.includes("--follow-symlinks, symlink paths, and hard-linked targets are unsupported"));
});

for (const args of [["--get=0"], ["--get", "0"], ["-g0"], ["-g", "0"]]) {
  test(`disabled acquisition applies a regular-file patch: ${args.join(" ")}`, async () => {
    const result = await run("patch", args, { files: { target: "old\n" }, input: replacement });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "patching file target\n");
    assert.equal(result.stderr, "");
    assert.equal(await contents(result.fs, "target"), "new\n");
    assert.deepEqual((await readFuseDirectory(result.fs, "/work")).map(entry => new TextDecoder().decode(entry.name)), ["target"]);
  });
}

for (const args of [["--get=1"], ["--get", "-1"], ["-g1"], ["-g", "-1"], ["--follow-symlinks"]]) {
  test(`unsupported acquisition or link following fails before reading input: ${args.join(" ")}`, async () => {
    const fs = await filesystem({ target: "old\n" });
    const before = await readFuseDirectory(fs, "/work");
    const result = await run("patch", args, {
      fs,
      input: { [Symbol.asyncIterator]() { throw new Error("must not read stdin"); } },
    });
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, args[0] === "--follow-symlinks"
      ? "patch: unsupported option: --follow-symlinks\n"
      : `patch: version-control acquisition is unsupported; use ${args[0]!.startsWith("--") ? "--get=0" : "-g0"}\n`);
    assert.equal(await contents(fs, "target"), "old\n");
    assert.deepEqual(await readFuseDirectory(fs, "/work"), before);
  });
}

for (const kind of ["symlink", "hardlink"] as const) {
  test(`${kind} target rejection preserves both names and their contents`, async () => {
    const fs = await filesystem({ original: "old\n" });
    if (kind === "symlink") await symlinkFusePath(fs, "original", "/work/target");
    else await linkFusePath(fs, "/work/original", "/work/target");
    const before = await readFuseDirectory(fs, "/work");
    const original = await statFusePath(fs, "/work/original");
    const result = await run("patch", [], { fs, input: replacement });
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, kind === "symlink"
      ? "patch: symlink paths are unsupported: /work/target\n"
      : "patch: hard-linked patch targets are unsupported: /work/target\n");
    assert.deepEqual(await statFusePath(fs, "/work/original"), original);
    assert.equal(await contents(fs, "original"), "old\n");
    assert.equal(await contents(fs, "target"), "old\n");
    assert.deepEqual(await readFuseDirectory(fs, "/work"), before);
    if (kind === "symlink") assert.equal(await readlinkFusePath(fs, "/work/target"), "original");
  });
}
