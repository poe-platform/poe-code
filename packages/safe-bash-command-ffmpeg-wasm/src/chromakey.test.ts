import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";
import cases from "./fixtures/chromakey-blend.json" with { type: "json" };

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Exact YUVA444P bytes recorded with single-threaded FFmpeg 7.0.2.
for (const fixture of cases) {
  for (const control of [true, false]) {
    test(`${control ? "preserves raw input" : "matches native chromakey neighborhood alpha"}: ${fixture.name}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        const input = Buffer.from(fixture.inputHex, "hex");
        await writeFuseFile(fs, "/in", input);
        let stderr = "";
        // Neighborhood edge state starts anew per filter-thread slice.
        const args = ["-filter_threads", "1", ...fixture.args];
        if (control) args[args.indexOf("-vf") + 1] = "null";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(control ? fixture.inputHex : fixture.outputHex, "hex"));
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      } finally {
        await fs.destroy();
      }
    });
  }
}
