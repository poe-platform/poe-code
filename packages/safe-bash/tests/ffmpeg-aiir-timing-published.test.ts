import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled aiir response reaches audio EOF at the configured rate", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", new Uint8Array(1024 * 4));
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "s16le", "-ar", "8000", "-ch_layout", "stereo", "-i", "/in",
      "-filter_complex", "[0:a]aiir=zeros='1 0.5|1 -0.5':poles='1 0|1 0':gains='1|1':format=tf:process=d:precision=dbl:normalize=0:response=1:channel=1:size=96x48:rate=20[a][out];[a]anullsink",
      "-map", "[out]", "-t", "0.25", "-bitexact", "-frames:v", "4", "-pix_fmt", "rgba", "-f", "framecrc", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  // Recorded response raster and clock; the graph depends on coefficients, not PCM values.
  assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(),
    "#tb 0: 1/20\n#media_type 0: video\n#codec_id 0: rawvideo\n#dimensions 0: 96x48\n#sar 0: 1/1\n" +
    "0,          0,          0,        1,    18432, 0xb8e1ec1e\n" +
    "0,          1,          1,        1,    18432, 0xb8e1ec1e\n" +
    "0,          2,          2,        1,    18432, 0xb8e1ec1e\n");
});
