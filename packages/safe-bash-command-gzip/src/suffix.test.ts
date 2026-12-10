import { mkdirFusePath, readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { helloMember, run } from "./test-helpers.js";

test("gzip skips an already compressed operand and compresses the remaining file", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/a", Buffer.from("hi\n"));
  await writeFuseFile(fs, "/work/b", Buffer.from("yo\n"));
  const first = await run("gzip", ["a"], undefined, { fs: fs, cwd: "/work" });
  assert.equal(first.exitCode, 0, first.stderr);
  assert.equal(first.stderr, "");
  const compressed = await readFuseFile(fs, "/work/a.gz");
  const stat = await statFusePath(fs, "/work/a.gz");

  const result = await run("gzip", ["a.gz", "b"], undefined, { fs: fs, cwd: "/work" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.length, 0);
  assert.equal(result.stderr, "gzip: a.gz already has .gz suffix -- unchanged\n");
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["a.gz", "b.gz"]);
  assert.deepEqual(await statFusePath(fs, "/work/a.gz"), stat);
  assert.deepEqual(await readFuseFile(fs, "/work/a.gz"), compressed);
  assert.equal(gunzipSync(compressed).toString(), "hi\n");
  assert.equal(gunzipSync(await readFuseFile(fs, "/work/b.gz")).toString(), "yo\n");
});

for (const [suffix, flags] of [[".gz", []], [".GZ", []], [".tgz", []], [".custom", ["-S", ".custom"]]] as const) {
  test(`gzip skips a sole ${suffix} operand and honors quiet`, async () => {
    for (const quiet of [[], ["-q"], ["-qq"]]) {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, `/a${suffix}`, helloMember);
      const result = await run("gzip", [...flags, ...quiet, `a${suffix}`], undefined, { fs: fs });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout.length, 0);
      assert.equal(result.stderr, quiet.length ? "" : `gzip: a${suffix} already has ${suffix} suffix -- unchanged\n`);
      assert.deepEqual(await readFuseFile(fs, `/a${suffix}`), new Uint8Array(helloMember));
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), [`a${suffix}`]);
    }
  });
}

test("recursive gzip skips compressed files and continues through the directory", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/dir");
  await writeFuseFile(fs, "/dir/a.gz", helloMember);
  await writeFuseFile(fs, "/dir/b", Buffer.from("yo\n"));
  const result = await run("gzip", ["-r", "dir"], undefined, { fs: fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stderr.endsWith("a.gz already has .gz suffix -- unchanged\n"), result.stderr);
  assert.deepEqual(await readFuseFile(fs, "/dir/a.gz"), new Uint8Array(helloMember));
  assert.equal(gunzipSync(await readFuseFile(fs, "/dir/b.gz")).toString(), "yo\n");
  assert.deepEqual((await readFuseDirectory(fs, "/dir")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["a.gz", "b.gz"]);
});

test("gzip suffix warnings do not suppress missing-file errors", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.gz", helloMember);
  const result = await run("gzip", ["a.gz", "missing.gz"], undefined, { fs: fs });
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.startsWith("gzip: a.gz already has .gz suffix -- unchanged\n"), result.stderr);
  assert.ok(result.stderr.includes("missing.gz"), result.stderr);
  assert.deepEqual(await readFuseFile(fs, "/a.gz"), new Uint8Array(helloMember));
});

test("gzip force and stdout still compress already suffixed files", async () => {
  for (const flag of ["-f", "-c"]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/a.gz", helloMember);
    const result = await run("gzip", [flag, "a.gz"], undefined, { fs: fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(gunzipSync(flag === "-c" ? result.stdout : await readFuseFile(fs, "/a.gz.gz")), helloMember);
    if (flag === "-c") assert.deepEqual(await readFuseFile(fs, "/a.gz"), new Uint8Array(helloMember));
    else await assert.rejects(statFusePath(fs, "/a.gz"), { code: "ENOENT" });
  }
});
