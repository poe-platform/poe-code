import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, setattrFusePath, statFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { fixture, run } from "./helpers.js";

for (const args of [[], ["-d", "@0"]]) {
  test(`touch follows dangling symlink chains ${args.join(" ")}`, async () => {
    const fs = await fixture({});
    await symlinkFusePath(fs, "missing", "/work/inner");
    await symlinkFusePath(fs, "inner", "/work/link");
    const result = await run("touch", [...args, "link"], { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal((await statFusePath(fs, "/work/link", { followFinal: false })).type, "symlink");
    assert.equal((await statFusePath(fs, "/work/inner", { followFinal: false })).type, "symlink");
    const target = await statFusePath(fs, "/work/missing");
    assert.equal(target.size, 0n);
    if (args.length) assert.equal(target.mtimeNs, 0n);
  });
}
for (const word of ["atime", "access", "use", "mtime", "modify"]) {
  test(`touch --time=${word} preserves the other timestamp and contents`, async () => {
    const fs = await fixture({ file: "keep" });
    await setattrFusePath(fs, "/work/file", { atimeNs: 100_000_000n, mtimeNs: 200_000_000n });
    const result = await run("touch", [`--time=${word}`, "-d", "@0", "file"], { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    const stat = await statFusePath(fs, "/work/file");
    const access = ["atime", "access", "use"].includes(word);
    assert.equal(stat.atimeNs, access ? 0n : 100_000_000n);
    assert.equal(stat.mtimeNs, access ? 200_000_000n : 0n);
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/file")).toString(), "keep");
  });
}
test("touch -t normalizes leap seconds across a year boundary", async () => {
  const fs = await fixture({ file: "keep" });
  const result = await run("touch", ["-t", "202412312359.60", "file"], { fs, env: { TZ: "UTC" } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await statFusePath(fs, "/work/file")).mtimeNs, BigInt(Date.parse("2025-01-01T00:00:00Z")) * 1_000_000n);
});

test("touch no-create skips dangling links and rejects loops and invalid options", async () => {
  const fs = await fixture({ file: "keep" });
  await symlinkFusePath(fs, "missing", "/work/link");
  assert.equal((await run("touch", ["-c", "link"], { fs })).exitCode, 0);
  await assert.rejects(statFusePath(fs, "/work/missing"), { code: "ENOENT" });
  await symlinkFusePath(fs, "loop", "/work/loop");
  assert.equal((await run("touch", ["loop"], { fs })).exitCode, 1);
  for (const args of [["--time=bad"], ["--time"], ["-t", "202401020304.61"]]) {
    assert.notEqual((await run("touch", [...args, "file"], { fs })).exitCode, 0);
  }
});
