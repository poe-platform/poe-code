import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfprobeCommand } from "safe-bash-command-ffprobe";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/optional-map-subtitles.json", import.meta.url), "utf8")) as {
  inputHex: string;
  cases: { name: string; args: string[]; exitCode: number; streams: unknown[] }[];
};

for (const { name, args, exitCode, streams } of fixture.cases) {
  it(`preserves automatic subtitle selection after ignored maps: ${name}`, async () => {
    const volume = Volume.fromJSON({});
    const input = Buffer.from(fixture.inputHex, "hex");
    volume.writeFileSync("/in", input);
    let stderr = "";
    const context = {
      args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    };
    const result = await executeWithVolume(createFfmpegCommand(), { ...context, command: "ffmpeg" }, volume);
    assert.equal(result.exitCode, exitCode, stderr);
    let stdout = "";
    const probe = await executeWithVolume(createFfprobeCommand(), {
      ...context, command: "ffprobe",
      args: ["-v", "error", "-show_entries", "stream=index,codec_type:stream_tags=title,language", "-of", "json", "/out"],
      stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(probe.exitCode, 0, stderr);
    const actual = JSON.parse(stdout) as { streams: { tags?: Record<string, string> }[] };
    assert.deepEqual(actual.streams.map(stream => ({ tags: {}, ...stream })), streams);
    assert.deepEqual(volume.readFileSync("/in"), input);
  });
}
