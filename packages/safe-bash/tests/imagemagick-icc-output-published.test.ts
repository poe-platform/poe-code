import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";

const input = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAADAAMDAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAAB//EABwQAAICAgMAAAAAAAAAAAAAAAEDAgQABRESIf/EABUBAQEAAAAAAAAAAAAAAAAAAAYH/8QAHxEBAQABAwUBAAAAAAAAAAAAAQIDBAYRAAUHEiEV/9oADAMBAAIRAxEAPwA/29Cona3EqT1guwyERyfAJEDC2n8obs7DH5mg1jOHEsyM47SReD2uapA+ArwAHAB1fts+MNp737FoNyd80Zk1eqwYcuWyrxl5LxRV36Y6iBqlqvWTlVfq9f/Z", "base64");
const profile = readFileSync(new URL("./fixtures/imagemagick-srgb.icc", import.meta.url));
// Recorded ImageMagick 7.1.2-35 Q16-HDRI RGB8 output with this sRGB profile.
const pixels = Buffer.from("e82b25126ae61f67ddef410ee92c0e2362ed0fc578ea3723dd3721", "hex");

test("bundled ImageMagick extracts exact ICC bytes at the requested path without changing pixels or inputs", async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createMagickCommand();
  let stderr = "";
  const context = { command: "magick", fs, cwd: "/", env: {}, stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("file output must not write stdout"); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    signal: AbortSignal.timeout(10000) };
  try {
    await writeFuseFile(fs, "/plain.jpg", input);
    await writeFuseFile(fs, "/sample.icc", profile);
    for (const args of [
      ["plain.jpg", "-profile", "sample.icc", "ICC:out.bin"],
      ["plain.jpg", "-profile", "sample.icc", "-write", "ICC:written.bin", "-depth", "8", "rgb:out.rgb"],
    ]) {
      const result = await command.execute({ ...context, args });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
    }
    for (const path of ["/out.bin", "/written.bin", "/sample.icc"]) {
      assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), profile);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.rgb")), pixels);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/plain.jpg")), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(),
      ["out.bin", "out.rgb", "plain.jpg", "sample.icc", "written.bin"]);
  } finally { await fs.destroy(); }
});

test("bundled ImageMagick rejects absent and removed ICC profiles without creating output", async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createMagickCommand();
  let stderr = "";
  const context = { command: "magick", fs, cwd: "/", env: {}, stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("file output must not write stdout"); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    signal: AbortSignal.timeout(10000) };
  try {
    await writeFuseFile(fs, "/plain.jpg", input);
    await writeFuseFile(fs, "/sample.icc", profile);
    for (const options of [[], ["-profile", "sample.icc", "+profile", "icc"]]) {
      stderr = "";
      const result = await command.execute({ ...context, args: ["plain.jpg", ...options, "ICC:out.bin"] });
      assert.equal(result.exitCode, 1, stderr);
      assert.ok(stderr.includes("no color profile is available"), stderr);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["plain.jpg", "sample.icc"]);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/plain.jpg")), input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/sample.icc")), profile);
    }
  } finally { await fs.destroy(); }
});

// Resource limits reject before reading the unprofiled image or creating output.
for (const [name, options, diagnostic] of [
  ["zero memory", ["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0"], "cache resources exhausted"],
  ["zero time", ["-limit", "time", "0"], "time limit exceeded"],
] as const) test(`bundled unprofiled ICC output rejects with ${name} without creating output`, async () => {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/plain.jpg", input);
    await writeFuseFile(fs, "/sample.icc", profile);
    const result = await createMagickCommand().execute({ command: "magick",
      args: [...options, "plain.jpg", "ICC:out.bin"],
      fs, cwd: "/", env: {}, stdin: (async function* () {})(), signal: AbortSignal.timeout(10000),
      stdout: { async write() { assert.fail("file output must not write stdout"); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.notEqual(result.exitCode, 0, stderr);
    assert.ok(stderr.includes(diagnostic), stderr);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["plain.jpg", "sample.icc"]);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/plain.jpg")), input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/sample.icc")), profile);
  } finally { await fs.destroy(); }
});
