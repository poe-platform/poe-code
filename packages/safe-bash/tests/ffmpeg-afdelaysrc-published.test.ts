import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import packets from "./fixtures/ffmpeg-afdelaysrc-packets.json" with { type: "json" };
import fractional from "./fixtures/ffmpeg-afdelaysrc-fractional.json" with { type: "json" };

async function run(source: string, output: string[] = []) {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  let reserved = 0, peak = 0, checks = 0;
  try {
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", source,
        "-f", "s16le", ...output, "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.ok(peak > 0);
    assert.ok(checks > 1);
    return Buffer.from(await readFuseFile(fs, "/out"));
  } finally {
    assert.equal(reserved, 0);
    fs.destroy();
  }
}

// FFmpeg 7.0.2 and an independent integer-delay model agree on these PCM16 bytes.
for (const taps of [65, 257, 1025]) test(`bundled afdelaysrc emits the ${taps}-tap stereo impulse`, async () => {
  const bytes = await run(`afdelaysrc=delay=3:sample_rate=8000:nb_samples=32:taps=${taps}:channel_layout=stereo`);
  const expected = Buffer.alloc(taps * 4);
  expected.writeInt16LE(32767, 12);
  expected.writeInt16LE(32767, 14);
  assert.deepEqual(bytes, expected);
});

for (const source of ["afdelaysrc=d=2.5:r=8000:n=4:t=17:c=mono", "afdelaysrc=2.5:8000:4:17:mono"])
  test(`bundled ${source} emits fractional coefficients across packet boundaries`, async () => {
    const bytes = await run(source, ["-f", "f32le"]);
    assert.equal(bytes.length, 17 * 4);
    // Independent cotangent form of the finite fractional-delay kernel.
    for (let i = 0; i < 17; i++) {
      const offset = i - 2.5;
      const expected = Math.sin(Math.PI * offset) / (17 * Math.tan(Math.PI * offset / 17));
      assert.ok(Math.abs(bytes.readFloatLE(i * 4) - expected) < 2e-6, `coefficient ${i}`);
    }
  });

test("bundled afdelaysrc derives default taps and honors frame limits", async () => {
  assert.deepEqual(await run("afdelaysrc"), Buffer.from("ff7fff7f", "hex"));
  assert.equal((await run("afdelaysrc=d=2.5:c=mono")).length, 21 * 2);
  const copied = await run("afdelaysrc=d=2.5:n=4:t=17:c=mono", ["-c:a", "copy", "-frames:a", "2", "-f", "f32le"]);
  assert.equal(copied.length, 32);
  assert.deepEqual(copied, await run("afdelaysrc=d=2.5:n=4:t=17:c=mono", ["-frames:a", "2", "-f", "f32le"]));
});

test("bundled afdelaysrc supports audio filtering, output trim and multichannel layouts", async () => {
  const bytes = await run("afdelaysrc=d=3:r=8000:n=4:t=65:c=5.1",
    ["-af", "volume=0.5", "-ss", "0.00025", "-t", "0.0005"]);
  const expected = Buffer.alloc(4 * 6 * 2);
  for (let c = 0; c < 6; c++) expected.writeInt16LE(16384, (6 + c) * 2);
  assert.deepEqual(bytes, expected);
});

for (const limits of [{ maxFileBytes: 127 }, { maxOutputBytes: 127 }, { maxOperations: 1 }]) {
  test(`bundled afdelaysrc preserves ${Object.keys(limits)[0]}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "";
    const result = await createFfmpegCommand({ limits }).execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i",
        "afdelaysrc=d=3:r=8000:n=32:t=65", "-f", "s16le", "maxOutputBytes" in limits ? "pipe:1" : "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("limit exceeded"), stderr);
  });
}

for (const stop of ["cancel", "budget"]) {
  test(`bundled afdelaysrc propagates ${stop} and releases reserved memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const controller = new AbortController();
    const reason = new Error(`stop afdelaysrc: ${stop}`);
    let reserved = 0, reservations = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i",
        "afdelaysrc=d=3:t=65", "-f", "s16le", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("output after cancellation"); } },
      stderr: { async write() {} },
      checkBudget() {
        if (reserved === 0) return;
        if (stop === "cancel") controller.abort(reason);
        else throw reason;
      },
      memoryBudget: { reserve(bytes) { reservations++; reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.ok(reservations > 0);
    assert.equal(reserved, 0);
  });
}

// Recorded FFmpeg 7.0.2 float32 coefficients; sinf/cosf can vary by one ulp.
for (const { delay, taps, monoHex } of fractional) {
  test(`bundled afdelaysrc emits ${taps} stereo fractional coefficients at delay ${delay}`, async () => {
    const canonical = await run(`afdelaysrc=delay=${delay}:sample_rate=8000:nb_samples=4:taps=${taps}:channel_layout=stereo`,
      ["-c:a", "pcm_f32le", "-f", "f32le"]);
    const aliases = await run(`afdelaysrc=d=${delay}:r=8000:n=4:t=${taps}:c=stereo`,
      ["-c:a", "pcm_f32le", "-f", "f32le"]);
    assert.equal(canonical.length, taps * 2 * 4);
    assert.deepEqual(aliases, canonical);
    const expected = Buffer.from(monoHex, "hex");
    for (let i = 0; i < taps; i++) {
      assert.deepEqual(canonical.subarray(i * 8, i * 8 + 4), canonical.subarray(i * 8 + 4, i * 8 + 8));
      assert.ok(Math.abs(canonical.readFloatLE(i * 8) - expected.readFloatLE(i * 4)) <= 1.5e-8, `coefficient ${i}`);
    }
  });
}

// Recorded FFmpeg 7.0.2 PCM16: two 13-sample aliases and the 33-sample control.
for (const { source, hex } of packets) {
  test(`bundled ${source} emits exactly one recorded packet`, async () => {
    assert.deepEqual(await run(source, ["-frames:a", "1"]), Buffer.from(hex, "hex"));
  });
}

test("bundled afdelaysrc one-frame output is the exact unrestricted prefix", async () => {
  const source = "afdelaysrc=t=33:d=0.25:n=13:sample_rate=8000";
  const full = await run(source);
  const first = await run(source, ["-frames:a", "1"]);
  assert.equal(full.length, 33 * 2 * 2);
  assert.equal(first.length, 13 * 2 * 2);
  assert.deepEqual(first, full.subarray(0, first.length));
});

test("bundled afdelaysrc stops a repeated source at the requested packet", async () => {
  assert.deepEqual(await run("afdelaysrc=t=33:d=0.25:n=13:sample_rate=8000,aloop=loop=-1:size=33",
    ["-frames:a", "1"]), Buffer.from(packets[0]!.hex, "hex"));
});

test("bundled afdelaysrc retains later packets needed by reverse before limiting output", async () => {
  const source = "afdelaysrc=t=33:d=0.25:n=13:sample_rate=8000";
  const full = await run(source);
  const reversed = await run(source, ["-af", "areverse", "-frames:a", "1"]);
  // Reversal emits the final short input packet (33 - 13 - 13 samples) first.
  const expected = Buffer.alloc(7 * 4);
  for (let i = 0; i < 7; i++) full.copy(expected, i * 4, full.length - (i + 1) * 4, full.length - i * 4);
  assert.deepEqual(reversed, expected);
});

test("bundled afdelaysrc rejects memory admission before generating a packet", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("afdelaysrc memory exhausted");
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", packets[0]!.source,
      "-frames:a", "1", "-f", "s16le", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes > 0); throw reason; } }
  })), error => error === reason);
  await assert.rejects(readFuseFile(fs, "/out"));
});
