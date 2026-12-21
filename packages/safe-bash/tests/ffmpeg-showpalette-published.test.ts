import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-showpalette.json.gz", import.meta.url))).toString()) as {
  case: { name: string; args: string[]; files: Record<string, [string, ...unknown[]]> };
  native: { hex: string };
}[];

for (const row of cases) {
  test(`bundled FFmpeg matches native ${row.case.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    try {
      for (const [name, [hex]] of Object.entries(row.case.files)) {
        await writeFuseFile(fs, `/${name}`, Buffer.from(hex, "hex"));
      }
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: row.case.args, fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      const expected = Buffer.from(row.native.hex, "hex");
      assert.equal(output.length, expected.length);
      assert.equal(output.findIndex((value, index) => value !== expected[index]), -1, "first differing native byte");
      for (const [name, [hex]] of Object.entries(row.case.files)) {
        assert.deepEqual(Buffer.from(await readFuseFile(fs, `/${name}`)), Buffer.from(hex, "hex"));
      }
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}
