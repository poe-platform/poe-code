import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: the authored write mask is exported as gray.
const pixels = Buffer.from("ff00000000ff00400000ff80ffffffff", "hex");
const input = Buffer.concat([Buffer.from("P7\nWIDTH 4\nHEIGHT 1\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"), pixels]);
const mask = Buffer.concat([Buffer.from("P5\n4 1\n255\n"), Buffer.from("004080ff", "hex")]);

test("bundled ImageMagick exports CLIP write masks at the requested path", async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createMagickCommand();
  let stderr = "";
  const context = { command: "magick", fs, cwd: "/", env: {}, stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("file output must not write stdout"); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    signal: AbortSignal.timeout(10000) };
  try {
    await writeFuseFile(fs, "/in.pam", input);
    await writeFuseFile(fs, "/mask.pgm", mask);
    const result = await command.execute({ ...context, args: ["in.pam", "-write-mask", "mask.pgm", "-write", "CLIP:out.pam", "+write-mask", "-depth", "8", "rgba:source.rgba"] });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const expected = Buffer.concat([Buffer.from("P7\nWIDTH 4\nHEIGHT 1\nDEPTH 1\nMAXVAL 65535\nTUPLTYPE GRAYSCALE\nENDHDR\n"), Buffer.from("000040408080ffff", "hex")]);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.pam")), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/source.rgba")), pixels);
    const final = await command.execute({ ...context, args: ["in.pam", "-write-mask", "mask.pgm", "CLIP:final.pam"] });
    assert.equal(final.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/final.pam")), expected);
    const decoded = await command.execute({ ...context, args: ["out.pam", "-depth", "8", "gray:decoded.gray"] });
    assert.equal(decoded.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/decoded.gray")), Buffer.from("004080ff", "hex"));
    const ordinary = await command.execute({ ...context, args: ["in.pam", "-depth", "8", "normal.pam"] });
    assert.equal(ordinary.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/normal.pam")), input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.pam")), input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/mask.pgm")), mask);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(),
      ["decoded.gray", "final.pam", "in.pam", "mask.pgm", "normal.pam", "out.pam", "source.rgba"]);
  } finally { await fs.destroy(); }
});

test("bundled ImageMagick rejects absent, read-only, and cleared CLIP masks", async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createMagickCommand();
  let stderr = "";
  const context = { command: "magick", fs, cwd: "/", env: {}, stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("file output must not write stdout"); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    signal: AbortSignal.timeout(10000) };
  try {
    await writeFuseFile(fs, "/in.pam", input);
    await writeFuseFile(fs, "/mask.pgm", mask);
    for (const options of [[], ["-read-mask", "mask.pgm"], ["-write-mask", "mask.pgm", "+write-mask"]]) {
      stderr = "";
      const result = await command.execute({ ...context, args: ["in.pam", ...options, "CLIP:out.pam"] });
      assert.equal(result.exitCode, 1);
      assert.ok(stderr.includes("image does not have a clip mask"), stderr);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["in.pam", "mask.pgm"]);
    }
  } finally { await fs.destroy(); }
});

test("bundled CLIP output honors file limits without overwriting the destination", async () => {
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode("KEEP");
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in.pam", input);
    await writeFuseFile(fs, "/mask.pgm", mask);
    await writeFuseFile(fs, "/out.pam", original);
    const result = await createMagickCommand({ limits: { maxFileBytes: 70 } }).execute({
      command: "magick", args: ["in.pam", "-write-mask", "mask.pgm", "CLIP:out.pam"], fs, cwd: "/", env: {},
      stdin: (async function* () {})(), signal: AbortSignal.timeout(10000),
      stdout: { async write() { assert.fail("file output must not write stdout"); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 1, stderr);
    assert.ok(stderr.includes("file write limit exceeded"), stderr);
    assert.deepEqual(await readFuseFile(fs, "/out.pam"), original);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.pam")), input);
  } finally { await fs.destroy(); }
});
