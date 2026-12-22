import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 RGBA palettes for 8x8 and 12x12 three-frame inputs.
const fixtures: Record<string, {
  case: { name: string; args: string[]; inputHex: string; settings: { max_colors: number } };
  expectedHex: string;
}> = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-palettegen-max-colors.json.gz", import.meta.url))).toString());

for (const { case: fixture, expectedHex } of Object.values(fixtures)) {
  test(`bundled palettegen honors the RGBA color limit: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "", checks = 0, reserved = 0, peak = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 16 * 16 * 4);
    assert.deepEqual(output, Buffer.from(expectedHex, "hex"));
    const colors = Array.from({ length: 256 }, (_, index) => output.readUInt32BE(index * 4));
    assert.equal(new Set(colors).size, fixture.settings.max_colors);
    assert.equal(colors[255], 0x00ff0000, "transparent lime is reserved at the final entry");
    const lastOpaque = fixture.settings.max_colors - 2;
    assert.ok(colors.slice(lastOpaque, 255).every(color => color === colors[lastOpaque]), "unused entries repeat the final opaque color");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.ok(peak >= 512 * 1024 * 1024);
    assert.equal(reserved, 0);
  });
}
