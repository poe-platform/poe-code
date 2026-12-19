import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { cutSubAudio } from "./audio-asubcut.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const input = Array.from({ length: 64 }, (_, i) => [12000, -4000, 800, -100][i % 4]!);
// Recorded FFmpeg 5.1.4 PCM16 output for a level change at 0.002 seconds.
const recorded = {
  8000: "0000000000000000000000000000000000000000000000000000000000000000942caaec3600b7fcdb2916eac6fd69faaf270ae8dafb9bf8fe2575e660fa3bf7b72446e548f939f6ca236ee483f887f52a23dfe305f818f5ca228ee3c1f7e2f4a0226fe3aef7d9f4a1227ae3c1f7f5f4c522a5e3f4f72ef50523eae33ef87df5",
  16000: "00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000b72d78ee930108fe2f2cfbec20009ffcd02aa4ebd3fe5bfb952972eaaafd3afa7c2862e9a2fc3af9842771e8b8fb58f8a9269ee7ecfa92f7ea25e5e63afae6f6"
};

for (const rate of [8000, 16000] as const) {
  it(`asubcut static control matches recorded ${rate} Hz samples`, async () => {
    const muted = input.map((sample, i) => i < rate * 0.002 ? 0 : sample);
    assert.equal((await run("asubcut=level=1", rate, false, [muted])).toString("hex"), recorded[rate]);
  });
  for (const graph of [false, true]) for (const target of ["asubcut", "asubcut@a"]) {
    it(`asubcut applies scheduled level at ${rate} Hz (target=${target}, graph=${graph})`, async () => {
      assert.equal((await run(`asendcmd=c='0.002 ${target} level 1',${target}=level=0`, rate, graph)).toString("hex"), recorded[rate]);
    });
  }
}

it("asubcut keeps filter history across repeated stereo level changes", async () => {
  const channels = [input, input.map(sample => -sample)];
  const scaled = channels.map(channel => channel.map((sample, i) => i < 16 ? sample : i < 32 ? 0 : i < 48 ? sample / 2 : sample));
  const output = await run("asendcmd=c='0.002 asubcut level 0;0.004 asubcut level 1/2;0.006 asubcut level 1',asubcut", 8000, false, channels);
  assert.deepEqual(output, await run("asubcut", 8000, false, scaled));
  assert.notDeepEqual(output.subarray(32, 64), Buffer.alloc(32));
});

it("asubcut routes commands only to the first matching or named instance", async () => {
  const first = "asubcut@first=level=0.5";
  const second = "asubcut@second=level=0.5";
  assert.deepEqual(await run(`asendcmd=c='0 asubcut level 1',${first},${second}`), await run(`asubcut=level=1,${second}`));
  assert.deepEqual(await run(`asendcmd=c='0 asubcut@second level 1',${first},${second}`), await run(`${first},asubcut=level=1`));
  assert.deepEqual(await run(`asendcmd=c='0 asubcut@missing level 0',${first}`), await run(first));
});

it("asubcut waits for the next sender frame and honors shifted timestamps", async () => {
  const expected = Buffer.from(recorded[8000], "hex");
  assert.deepEqual(await run("asendcmd=c='0.001 asubcut level 1',asubcut=level=0"), expected);
  assert.deepEqual(await run("asetpts=PTS+1/TB,asendcmd=c='1.002 asubcut level 1',asubcut=level=0"), expected);
  assert.deepEqual(await run("asubcut=level=0,asendcmd=c='0 asubcut level 1'"), expected);
  assert.deepEqual(await run("asendcmd=c='0.008 asubcut level 1',asubcut=level=0"), Buffer.alloc(128));
});

it("asubcut rejects invalid level commands without losing later valid updates", async () => {
  for (const value of ["-1", "2", "NaN", "unknown", "1+", "1/0"]) {
    assert.deepEqual(await run(`asendcmd=c='0 asubcut level ${value};0.002 asubcut level max',asubcut=level=0`), Buffer.from(recorded[8000], "hex"));
  }
});

it("asubcut bounds command-expression memory and propagates CPU admission failures", async (t) => {
  const samples = [new Float64Array([0.25])];
  const commands = [{ sample: 0, action: "level", expression: `1${"+0".repeat(4096)}` }];
  await assert.rejects(cutSubAudio(samples, 8000, "asubcut", "pcm_s16le",
    new MediaBudgetTracker({ maxMemoryBytes: 256 }), undefined, undefined, commands), /maxMemoryBytes/);
  const budget = new MediaBudgetTracker();
  const reason = new Error("command CPU limit");
  t.mock.method(budget, "checkCpu", () => {
    if (budget.getStats().currentMemoryBytes > 1000) throw reason;
  });
  await assert.rejects(cutSubAudio(samples, 8000, "asubcut", "pcm_s16le", budget, undefined, undefined, commands), error => error === reason);
});

it("asubcut propagates cancellation during a scheduled expression", async (t) => {
  const controller = new AbortController();
  const reason = new Error("cancel scheduled level");
  const budget = new MediaBudgetTracker();
  t.mock.method(budget, "checkCpu", () => {
    if (budget.getStats().currentMemoryBytes > 1000) controller.abort(reason);
  });
  const commands = [{ sample: 0, action: "level", expression: `1${"+0".repeat(4096)}` }];
  await assert.rejects(cutSubAudio([new Float64Array([0.25])], 8000, "asubcut", "pcm_s16le",
    budget, controller.signal, undefined, commands), error => error === reason);
});

async function run(filter: string, rate = 8000, graph = false, channels = [input]) {
  const pcm = Buffer.alloc(input.length * channels.length * 2);
  for (let i = 0; i < input.length; i++) for (const [c, channel] of channels.entries()) {
    pcm.writeInt16LE(channel[i]!, (i * channels.length + c) * 2);
  }
  const volume = Volume.fromJSON({ "/in": pcm });
  let stderr = "";
  const chain = `asetnsamples=n=16:p=0,${filter}`;
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-f", "s16le", "-ar", String(rate), "-ac", String(channels.length), "-i", "/in",
      ...(graph ? ["-filter_complex", `[0:a]${chain}[out]`, "-map", "[out]"] : ["-af", chain]), "-f", "s16le", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  return volume.readFileSync("/out") as Buffer;
}
