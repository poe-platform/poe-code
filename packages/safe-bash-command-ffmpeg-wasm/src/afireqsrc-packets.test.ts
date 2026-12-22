import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// FFmpeg 7.0.2 recording: the complete 64-tap, mono PCM16 kernel.
const coefficients = Buffer.from(
  "0000f7fff4fffeff02000900fdfff6ffe8fff1fff7ff0e0007000100dbffd7ffd2ff0300" +
  "11002600daffadff59ffa9ffe2ffa5002a008aff3efc96faf3f59309ff7f9309f3f596fa" +
  "3efc8aff2a00a500e2ffa9ff59ffadffdaff260011000300d2ffd7ffdbff010007000e00" +
  "f7fff1ffe8fff6fffdff09000200fefff4fff7ff",
  "hex"
);

for (const packetSize of ["", ":n=13", ":nb_samples=13"]) {
  test(`afireqsrc emits only its first coefficient packet (${packetSize || "default"})`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-y", "-f", "lavfi", "-i",
        `afireqsrc=sample_rate=8000:taps=64:preset=custom:bands=100 500 2000 3500:gains=0 3 -3 0:phase=linear${packetSize}`,
        "-frames:a", "1", "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(output, packetSize ? coefficients.subarray(0, 26) : coefficients);
  });
}
