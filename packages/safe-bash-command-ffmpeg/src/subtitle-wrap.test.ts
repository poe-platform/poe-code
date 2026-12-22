import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings: both invalid values exit 234 without creating output.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/subtitles-wrap.json.gz", import.meta.url))).toString()) as {
  name: string;
  args: string[];
  inputHex: string;
  subtitleFiles: Record<string, string>;
  limits: FfmpegCommandsOptions["limits"];
  expectedExitCode: number;
  expectedOutput: boolean;
}[];

for (const fixture of [...cases, ...["0", "1", "true", "false", "yes", "no", "on", "off"].map(value => ({
  ...cases[0]!, name: `subtitles/valid-wrap-${value}`,
  args: cases[0]!.args.map(arg => arg.startsWith("subtitles=") ? `subtitles=filename=/captions.srt:wrap_unicode=${value}` : arg),
  expectedExitCode: 0, expectedOutput: true
}))]) {
  it(fixture.name, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.inputHex, "hex"),
      ...Object.fromEntries(Object.entries(fixture.subtitleFiles).map(([path, hex]) => [path, Buffer.from(hex, "hex")])) });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits: fixture.limits }), {
      command: "ffmpeg", args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, fixture.expectedExitCode, stderr);
    assert.equal(volume.existsSync("/out"), fixture.expectedOutput);
    if (fixture.expectedExitCode !== 0) assert.ok(stderr.includes("wrap_unicode"), stderr);
  });
}
