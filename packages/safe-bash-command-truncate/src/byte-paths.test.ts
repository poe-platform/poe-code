import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { createCommandArguments, shellValueFromBytes } from "safe-bash-contracts";
import { run, withoutBlockMetadata, wrapped } from "./fixtures.js";

function byteFileSystem() {
  const memory = createMemoryFuseFileSystem();
  // The memory provider requires UTF-8; model a byte-capable provider with hex keys.
  const key = (name: Uint8Array) => Buffer.from(Buffer.from(name).toString("hex"));
  return wrapped(memory, {
    lookup: (parent, name, options) => memory.lookup(parent, key(name), options),
    create: (parent, name, options) => memory.create!(parent, key(name), options),
    mkdir: (parent, name, mode, options) => memory.mkdir!(parent, key(name), mode, options),
  });
}

// GNU coreutils 9.7 passes filename bytes to open/stat without UTF-8 decoding.
for (const name of [Uint8Array.of(255), Uint8Array.of(195, 40), new TextEncoder().encode("café")]) {
  test(`truncate preserves filename bytes ${name}`, async () => {
    const fs = byteFileSystem();
    try {
      await mkdirFusePath(fs, "/été");
      const path = new BytePath(Buffer.concat([Buffer.from("/été/"), name]));
      const replacement = `/été/${new TextDecoder().decode(name)}`;
      await writeFuseFile(fs, replacement, Buffer.from("untouched"));
      const values = createCommandArguments(["-s3", shellValueFromBytes(name)]);
      assert.deepEqual(await run(values.args, fs, {}, { argumentValues: values, cwd: "/été" }),
        { exitCode: 0, stdout: "", stderr: "" });
      const valid = new TextDecoder().decode(name) === "café";
      assert.deepEqual(await readFuseFile(fs, path), valid ? new TextEncoder().encode("unt") : new Uint8Array(3));
      if (!valid) assert.equal(Buffer.from(await readFuseFile(fs, replacement)).toString(), "untouched");

      const absolute = createCommandArguments(["-s+2", shellValueFromBytes(path.bytes())]);
      assert.deepEqual(await run(absolute.args, fs, {}, { argumentValues: absolute }),
        { exitCode: 0, stdout: "", stderr: "" });
      assert.equal((await statFusePath(fs, path)).size, 5n);

      const reference = createCommandArguments([shellValueFromBytes(Buffer.concat([Buffer.from("--reference="), path.bytes()])), "/copy"]);
      assert.deepEqual(await run(reference.args, fs, {}, { argumentValues: reference }),
        { exitCode: 0, stdout: "", stderr: "" });
      assert.deepEqual(await readFuseFile(fs, "/copy"), new Uint8Array(5));
    } finally { await fs.destroy(); }
  });
}

test("truncate preserves no-create and trailing-slash behavior for byte paths", async () => {
  const fs = byteFileSystem();
  try {
    const path = new BytePath(Uint8Array.of(47, 255));
    const missing = createCommandArguments(["-cs0", shellValueFromBytes(path.bytes())]);
    assert.deepEqual(await run(missing.args, fs, {}, { argumentValues: missing }),
      { exitCode: 0, stdout: "", stderr: "" });
    await assert.rejects(statFusePath(fs, path), { code: "ENOENT" });
    const trailing = createCommandArguments(["-s0", shellValueFromBytes(Uint8Array.of(47, 255, 47))]);
    const result = await run(trailing.args, fs, {}, { argumentValues: trailing });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Is a directory/);
    await assert.rejects(statFusePath(fs, path), { code: "ENOENT" });
  } finally { await fs.destroy(); }
});

test("truncate passes byte paths to the block-size callback and enforces entry limits", async () => {
  const fs = byteFileSystem();
  try {
    const path = new BytePath(Uint8Array.of(47, 255));
    const values = createCommandArguments(["-os2", shellValueFromBytes(path.bytes()), "/skipped"]);
    const result = await run(values.args, withoutBlockMetadata(fs), {
      limits: { maxEntries: 1 },
      ioBlockSize(path) {
        assert.ok(path instanceof BytePath);
        assert.deepEqual(path.bytes(), Uint8Array.of(47, 255));
        return 4n;
      },
    }, { argumentValues: values });
    assert.deepEqual(result, { exitCode: 1, stdout: "", stderr: "truncate: entry limit exceeded\n" });
    assert.deepEqual(await readFuseFile(fs, path), new Uint8Array(8));
    await assert.rejects(statFusePath(fs, "/skipped"), { code: "ENOENT" });
  } finally { await fs.destroy(); }
});
