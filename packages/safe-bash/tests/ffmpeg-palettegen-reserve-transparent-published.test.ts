import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 RGBA palettes for three-frame 8x8 and 12x12 inputs.
const fixtures: Record<string, {
  case: {
    name: string;
    args: string[];
    inputHex: string;
    settings: { max_colors: number; reserve_transparent: number; transparency_color: string };
  };
  expectedHex: string;
}> = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-palettegen-reserve-transparent.json.gz", import.meta.url))).toString());

for (const { case: fixture, expectedHex } of Object.values(fixtures)) {
  // The two option baselines contain the same input, arguments and output.
  if (fixture.name.endsWith("transparency_color/baseline")) continue;
  for (const color of fixture.settings.reserve_transparent ? [fixture.settings.transparency_color] : ["lime", "red"]) {
    test(`bundled palettegen transparency: ${fixture.name}/${color}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.from(fixture.inputHex, "hex");
      await writeFuseFile(fs, "/in", input);
      let stderr = "", checks = 0, reserved = 0, peak = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg",
        args: fixture.args.map(arg => arg.replace(`transparency_color=${fixture.settings.transparency_color}`, `transparency_color=${color}`)),
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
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
      assert.deepEqual(output, Buffer.from(expectedHex, "hex"));
      const colors = Array.from({ length: 256 }, (_, index) => output.readUInt32BE(index * 4));
      assert.equal(new Set(colors).size, fixture.settings.max_colors);
      const opaqueCount = fixture.settings.max_colors - fixture.settings.reserve_transparent;
      const paddingEnd = 256 - fixture.settings.reserve_transparent;
      assert.ok(colors.slice(opaqueCount - 1, paddingEnd).every(value => value === colors[opaqueCount - 1]));
      for (let index = 0; index < paddingEnd; index++) assert.equal(output[index * 4 + 3], 255);
      if (fixture.settings.reserve_transparent) assert.equal(colors[255], color === "red" ? 0xff000000 : 0x00ff0000);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(checks > 1);
      assert.ok(peak >= 512 * 1024 * 1024);
      assert.equal(reserved, 0);
    });
  }
}
