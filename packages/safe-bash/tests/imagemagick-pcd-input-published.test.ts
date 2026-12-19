import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { Shell } from "../src/shell/index.js";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";
import reference from "./fixtures/imagemagick-pcd-reference.json" with { type: "json" };

// The PCD and PCDS inputs have identical bytes. Keep one compressed fixture;
// expected pixels come from the independent Q8 decode recorded alongside it.
const input = gunzipSync(readFileSync(new URL("./fixtures/imagemagick-input.pcd.gz", import.meta.url)));
assert.equal(createHash("sha256").update(input).digest("hex"), reference.sha256);

for (const expected of reference.cases) {
  test(`bundled ${expected.format} input, scene ${expected.scene ?? "default"}, orientation ${expected.orientation}`, async () => {
    const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    const bytes = Buffer.from(input), format = expected.format.toLowerCase();
    bytes[0x0e02] = expected.orientation;
    const filename = `input.${format}`, scene = expected.scene === null ? "" : `[${expected.scene}]`;
    try {
      await writeFuseFile(fs, "/" + filename, bytes);
      const sources = expected.orientation === 0 ? [filename, `${format}:${filename}`] : [`${format}:${filename}`];
      for (const source of sources) {
        const identified = await shell.exec(`magick identify -format '%m %w %h;' '${source}${scene}'`);
        assert.equal(identified.exitCode, 0, identified.stderr);
        assert.equal(identified.stderr, "");
        assert.equal(identified.stdout, `${expected.format} ${expected.width} ${expected.height};`);

        const converted = await shell.exec(`magick '${source}${scene}' -depth 8 output.png`);
        assert.equal(converted.exitCode, 0, converted.stderr);
        assert.equal(converted.stderr, "");
        const image = decodeImage(await readFuseFile(fs, "/output.png"));
        assert.equal(image.width, expected.width);
        assert.equal(image.height, expected.height);
        for (const sample of expected.samples) {
          const offset = (sample.y * image.width + sample.x) * 4;
          const actual = [...image.data.subarray(offset, offset + 4)];
          // Q16 HDRI and the recorded Q8 conversion differ by at most one level.
          assert.ok(actual.every((value, channel) => Math.abs(value - sample.rgba[channel]!) <= 1),
            `${source}${scene} (${sample.x},${sample.y}): ${actual} versus ${sample.rgba}`);
        }
      }
      assert.deepEqual(await readFuseFile(fs, "/" + filename), new Uint8Array(bytes));
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}

test("buffered PCD stdin agrees with retained file input", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  const stdout: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, "/input.pcd", input);
    const retained = await shell.exec("magick 'pcd:input.pcd[0]' -depth 8 rgba:-");
    assert.equal(retained.exitCode, 0, retained.stderr);
    assert.equal(retained.stderr, "");
    const buffered = await createMagickCommand().execute({
      command: "magick", args: ["pcd:-[0]", "-depth", "8", "rgba:-"],
      fs, cwd: "/", env: {}, stdin: toByteSource(input), signal: AbortSignal.timeout(5000),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
    });
    assert.equal(buffered.exitCode, 0);
    assert.equal(retained.stdoutBytes.length, 192 * 128 * 4);
    assert.deepEqual(new Uint8Array(Buffer.concat(stdout)), retained.stdoutBytes);
  } finally { await shell.dispose(); await fs.destroy(); }
});

for (const refusal of ["memory", "input", "cpu", "cancel"] as const) {
  test(`PCD ${refusal} refusal preserves the destination and releases reservations`, async () => {
    const memory = createMemoryFuseFileSystem(), controller = new AbortController();
    const reason = new Error(`PCD ${refusal} refused`), original = Uint8Array.of(1, 2, 3);
    let live = 0, reads = 0, stderr = "", rejected = false;
    const fs = { ...memory, async read(...args: Parameters<typeof memory.read>) {
      assert.ok(live > 0, "reserve decoded storage before reading image data");
      const bytes = await memory.read(...args);
      reads++;
      assert.ok(bytes.length <= 65536, "bound each input transfer");
      if (refusal === "cancel") controller.abort(reason);
      return bytes;
    } };
    try {
      await writeFuseFile(memory, "/input.pcd", input);
      await writeFuseFile(memory, "/out.png", original);
      const result = await Promise.resolve(createMagickCommand({
        limits: refusal === "input" ? { maxInputBytes: input.length - 1 } : {},
      }).execute({
        command: "magick", args: ["pcd:input.pcd[0]", "-depth", "8", "out.png"],
        fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: controller.signal,
        stdout: { async write() { assert.fail("unexpected output"); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { if (refusal === "cpu" && reads > 0) throw reason; },
        memoryBudget: { reserve(bytes) {
          if (refusal === "memory") throw reason;
          live += bytes;
          return () => { live -= bytes; };
        } },
      })).catch(error => { assert.equal(error, reason); rejected = true; return { exitCode: 1 }; });
      assert.equal(result.exitCode, 1);
      if (!rejected) assert.ok(stderr.includes("input limit exceeded"), stderr);
      assert.equal(live, 0);
      if (refusal === "memory") assert.equal(reads, 0);
      else assert.ok(reads > 0);
      assert.deepEqual(await readFuseFile(memory, "/out.png"), original);
      assert.deepEqual(await readFuseFile(memory, "/input.pcd"), new Uint8Array(input));
    } finally { await memory.destroy(); }
  });
}
