import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { parseMp4, parseMp4Boxes } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixture from "./use-tfdt.json" with { type: "json" };

const outputArgs = ["-map", "0:v", "-c:v", "copy", "-f", "framecrc", "/out.dat"];
const packets = (text: string) => text.split("\n").filter(line => line && !line.startsWith("#")).map(line => line.split(",").slice(0, 6).map(value => value.trim()));
const expected = (shift = 0) => packets(fixture.packets.join("\n")).map(row => [row[0], String(Number(row[1]) + shift), String(Number(row[2]) + shift), ...row.slice(3)]);

function input(clock = "both", offset = true): Buffer {
  const bytes = Buffer.from(fixture.inputs["local-sidx"], "base64");
  for (const box of parseMp4Boxes(bytes)) {
    if (box.type === "sidx") {
      if (clock === "tfdt" || clock === "neither") bytes.write("free", box.offset + 4);
      else if (offset) {
        const view = new DataView(bytes.buffer, bytes.byteOffset + box.offset + box.headerSize);
        view.setBigUint64(12, view.getBigUint64(12) + 16384n);
      }
    }
    if (clock === "sidx" || clock === "neither") for (const traf of box.children ?? []) {
      for (const child of traf.children ?? []) if (child.type === "tfdt") bytes.write("free", child.offset + 4);
    }
  }
  return bytes;
}

async function run(args: string[], bytes = input(), limits = {}) {
  const volume = Volume.fromJSON({ "/in.mp4": bytes });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    command: "ffmpeg", ...createCommandArguments(["-v", "error", "-y", "-copyts", ...args]), cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  }, volume);
  return { result, stderr, output: volume.existsSync("/out.dat") ? String(volume.readFileSync("/out.dat")) : "" };
}

for (const value of [undefined, "1", "true", "yes", "on", "0", "false", "no", "off"]) {
  it(`selects the recorded fragment timestamp origin with use_tfdt=${value ?? "default"}`, async () => {
    const { result, stderr, output } = await run([...(value === undefined ? [] : ["-use_tfdt", value]), "-i", "/in.mp4", ...outputArgs]);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(packets(output), expected(["0", "false", "no", "off"].includes(value ?? "") ? 16384 : 0));
  });
}

for (const clock of ["sidx", "tfdt", "neither"]) {
  it(`falls back to ${clock} fragment clocks`, async () => {
    for (const value of [undefined, "0", "1"]) {
      const { result, stderr, output } = await run([...(value === undefined ? [] : ["-use_tfdt", value]), "-i", "/in.mp4", ...outputArgs], input(clock));
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(packets(output), expected(clock === "sidx" ? 16384 : 0));
    }
  });
}

for (const name of ["local-sidx", "mfra", "no-trailer"] as const) {
  it(`preserves the recorded ${name} control for default/0/1`, async () => {
    for (const value of [undefined, "0", "1"]) {
      const { result, stderr, output } = await run([...(value === undefined ? [] : ["-use_tfdt", value]), "-i", "/in.mp4", ...outputArgs], Buffer.from(fixture.inputs[name], "base64"));
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(packets(output), expected());
    }
  });
}

it("resets use_tfdt at the next input", async () => {
  const args = ["-use_tfdt", "0", "-i", "/in.mp4", "-i", "/in.mp4", "-map", "1:v", "-c:v", "copy", "-f", "framecrc", "/out.dat"];
  const { result, stderr, output } = await run(args);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(packets(output), expected());
});

for (const args of [["-use_tfdt", "2", "-i", "/in.mp4"], ["-use_tfdt", "garbage", "-i", "/in.mp4"], ["-use_tfdt"], ["-i", "/in.mp4", "-use_tfdt", "0"]]) {
  it(`rejects invalid or misplaced use_tfdt: ${args.join(" ")}`, async () => {
    const { result, stderr, output } = await run([...args, ...outputArgs]);
    assert.notEqual(result.exitCode, 0);
    assert.match(stderr, /use_tfdt.*boolean.*before an input/);
    assert.equal(output, "");
  });
}

for (const [value, shift] of [["on", 0], ["off", 16384]] as const) {
  it(`passes use_tfdt=${value} through the synchronous evaluator`, () => {
    let output: Uint8Array | undefined;
    const args = ["-v", "error", "-copyts", "-use_tfdt", value, "-i", "/in.mp4", "-c", "copy",
      "-avoid_negative_ts", "disabled", "-movflags", "+empty_moov+frag_keyframe", "/out.mp4"];
    assert.equal(evalSyncFfmpeg(args, undefined, path => path === "/in.mp4" ? input() : undefined, (_path, bytes) => {
      output = bytes; return true;
    }), "");
    const track = parseMp4(output!).tracks[0]!;
    assert.deepEqual(track.samples.map(sample => [sample.dts, sample.pts]),
      expected(shift).map(row => [Number(row[1]), Number(row[2])]));
  });
}

for (const limit of ["maxInputBytes", "maxOutputBytes", "maxMemoryBytes", "maxCpuMs"] as const) {
  it(`preserves ${limit} enforcement with use_tfdt disabled`, async t => {
    let ticks = 0;
    if (limit === "maxCpuMs") {
      t.mock.method(Date, "now", () => ticks++ * 100);
      await assert.rejects(run(["-use_tfdt", "0", "-i", "/in.mp4", ...outputArgs], input(), { maxCpuMs: 1 }), { limitName: "maxCpuMs" });
      return;
    }
    const { result, stderr, output } = await run(["-use_tfdt", "0", "-i", "/in.mp4", ...outputArgs], input(), { [limit]: 1 });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(limit === "maxInputBytes" ? "EFBIG" : limit), stderr);
    assert.equal(output, "");
  });
}
