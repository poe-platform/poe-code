import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { encodeWav } from "@poe-code/audio-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume, observeFiles } from "./test-filesystem.test.js";

const wav = encodeWav({ sampleRate: 8000,
  channels: [Float64Array.from([100, -200, 300, -400], value => value / 32768)] });

for (const map of ["0:a:0:extra", "0:0:extra", "0:a:0:extra?", "0:0:extra?",
  "-0:a:0:extra?", "0:p:1:a:0:extra", "0:V:0:extra?", "0:a:0:",
  "0:a:p:1:0:extra", "0:a:p:1:0:extra?", "-0:a:p:1:0:extra?", "0:a:p:1:a:0:"]) {
  it(`rejects trailing numeric map components in ${map} before media I/O`, async () => {
    const volume = Volume.fromJSON({ "/in.wav": Buffer.from(wav), "/out.wav": "keep" });
    const opens: string[] = [];
    let stderr = "";
    let stdout = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-y", "-i", "/in.wav", "-map", map, "-c", "copy", "/out.wav"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume, memory => observeFiles(memory, { open: path => { opens.push(path); } }));
    assert.equal(result.exitCode, 234, stderr);
    const specifier = map.slice(map.indexOf(":") + 1).replaceAll("?", "");
    assert.ok(stderr.includes(`Invalid stream specifier: ${specifier}`), stderr);
    assert.equal(stdout, "");
    assert.equal(volume.readFileSync("/out.wav", "utf8"), "keep");
    assert.deepEqual(opens, []);
  });
}

for (const maps of [["0:a:0"], ["0:0"], ["0:a:0", "0:a:9?"], ["0:a:0", "0:9?"]]) {
  it(`preserves valid numeric maps and optional absent ordinals: ${maps.join(" ")}`, async () => {
    const volume = Volume.fromJSON({ "/in.wav": Buffer.from(wav) });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-i", "/in.wav", ...maps.flatMap(map => ["-map", map]), "-c", "copy", "-f", "s16le", "/out.pcm"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(volume.readFileSync("/out.pcm").toString("hex"), "640038ff2c0170fe");
  });
}
