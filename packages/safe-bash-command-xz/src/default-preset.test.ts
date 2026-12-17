import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { chunks, run } from "../tests/helpers.js";
import { parseOptions } from "./options.js";

const plain = Buffer.from("default compression preset\n".repeat(20));

test("XZ and LZMA aliases inherit preset 6 unless explicitly overridden", () => {
  for (const command of ["xz", "unxz", "xzcat", "lzma", "unlzma", "lzcat"]) {
    assert.equal(parseOptions(command, ["--compress"]).level, 6);
    assert.equal(parseOptions(command, ["--compress", "-1"]).level, 1);
  }
});

for (const command of ["xz", "lzma"]) {
  test(`${command} defaults to preset 6 output and preserves explicit preset 1`, async () => {
    const defaults = await run(command, ["-c"], chunks(plain));
    const preset6 = await run(command, ["-6c"], chunks(plain));
    const preset1 = await run(command, ["-1c"], chunks(plain));
    for (const result of [defaults, preset6, preset1]) {
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
    }
    assert.deepEqual(defaults.stdout, preset6.stdout);
    // XZ Utils presets 6 and 1 use 8 MiB and 1 MiB dictionaries respectively.
    if (command === "xz") {
      assert.equal(defaults.stdout[16], 22);
      assert.equal(preset1.stdout[16], 16);
    } else {
      assert.equal(defaults.stdout.readUInt32LE(1), 8 * 1024 ** 2);
      assert.equal(preset1.stdout.readUInt32LE(1), 1024 ** 2);
    }
    const decoded = await run(command, ["-dc"], chunks(defaults.stdout));
    assert.equal(decoded.exitCode, 0, decoded.stderr);
    assert.equal(decoded.stderr, "");
    assert.deepEqual(decoded.stdout, plain);
  });
}

test("default preset respects strict memory limits and preserves existing files", async () => {
  const fs = (await run("xz", ["--help"])).fs;
  await writeFuseFile(fs, "/payload", plain);
  await writeFuseFile(fs, "/payload.xz", Buffer.from("existing"));
  const result = await run("xz", ["-f", "--memlimit-compress=16MiB", "--no-adjust", "/payload"], chunks(), { fs });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout.length, 0);
  assert.match(result.stderr, /memory/);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/payload")), plain);
  assert.equal(Buffer.from(await readFuseFile(fs, "/payload.xz")).toString(), "existing");
});
