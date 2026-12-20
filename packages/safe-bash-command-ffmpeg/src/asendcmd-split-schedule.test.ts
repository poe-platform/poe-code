import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function render(filter: string, channels = 1) {
  const input = Buffer.alloc(37 * channels * 8);
  for (let sample = 0; sample < 37 * channels; sample++) input.writeDoubleLE(0.125, sample * 8);
  const volume = Volume.fromJSON({ "/in": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-f", "f64le", "-ar", "8000", "-ac", String(channels), "-i", "/in",
      "-filter_complex", filter, "-map", "[o]", "-f", "f64le", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  const output = volume.readFileSync("/out") as Buffer;
  assert.equal(output.length, input.length);
  return output;
}

for (const channels of [1, 2]) {
  for (const packet of [3, 5, 7]) {
    for (const [mode, commands] of [
      ["weights", ["weights 1|3", "weights 3|1", "weights 0|1"]],
      ["normalize", ["normalize 0", "normalize 1", "normalize 0"]],
      ["combined", ["weights 1|3", "normalize 0", "weights 3|1"]]
    ] as const) {
      it(`preserves a quoted ${mode} schedule before asplit (${channels} channels, ${packet} samples per frame)`, async () => {
        const events = commands.map((command, index) => `${[5.5, 13.5, 24.5][index]! / 8000} amix ${command}`);
        const graph = (sender: string) => `[0:a]asetnsamples=n=${packet}:p=0,${sender},asplit=2[a][b];` +
          "[b]volume=3:precision=double[y];[a][y]amix=inputs=2:duration=shortest:dropout_transition=0[o]";
        // Compare schedule encodings without prescribing the mixer's separate timing behavior.
        const chained = await render(graph(events.map(event => `asendcmd=c='${event}'`).join(",")), channels);
        assert.deepEqual(await render(graph(`asendcmd=c='${events.join(";")}'`), channels), chained);
      });
    }
  }
}

it("preserves command lists and frame timing through repeated branch serialization", async () => {
  const output = await render("[0:a]asetnsamples=n=3:p=0," +
    "asendcmd=c='0.0006875 volume@v volume max(2,3),volume@v volume 2;0.0016875 volume@v volume 1;0.0030625 volume@v volume 4'," +
    "asplit=2[a][unused];[unused]anullsink;[a]asplit=2[b][other];[other]anullsink;[b]volume@v=1:precision=double[o]");
  assert.deepEqual(Array.from({ length: 37 }, (_, index) => output.readDoubleLE(index * 8)),
    [6, 9, 12, 10].flatMap((length, index) => Array<number>(length).fill([0.125, 0.25, 0.125, 0.5][index]!)));
});

it("preserves literal quotes and backslashes alongside escaped schedule separators", async () => {
  const target = String.raw`volume@v\'\\name`;
  const output = await render(`[0:a]asetnsamples=n=3:p=0,asendcmd=c=0.0006875 ${target} volume 2\\;` +
    `0.0016875 ${target} volume 1,asplit=2[a][unused];[unused]anullsink;[a]${target}=1:precision=double[o]`);
  assert.deepEqual(Array.from({ length: 37 }, (_, index) => output.readDoubleLE(index * 8)),
    Array.from({ length: 37 }, (_, index) => index >= 6 && index < 15 ? 0.25 : 0.125));
});
