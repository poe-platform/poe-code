import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createSoxCommand, soxCommands } from "../src/commands/sox/index.js";
import reference from "./fixtures/sox-g711.json" with { type: "json" };

// Recorded SoX 14.4.2 -D output: signed PCM16, both signs, small amplitudes,
// segment boundaries and endpoints. Decoding covers every codeword in order.
const input = Buffer.alloc(reference.samples.length * 2);
reference.samples.forEach((sample, index) => input.writeInt16LE(sample, index * 2));
const rawInput = "-t raw -r 8000 -c 1 -e signed-integer -b 16 -L /in.raw";

function payload(bytes: Uint8Array, type: string) {
  const data = Buffer.from(bytes);
  if (type === "raw") return data;
  if (type === "au") {
    assert.equal(data.toString("ascii", 0, 4), ".snd");
    return data.subarray(data.readUInt32BE(4));
  }
  assert.equal(data.toString("ascii", 0, 4), "RIFF");
  for (let offset = 12; offset + 8 <= data.length;) {
    const size = data.readUInt32LE(offset + 4);
    if (data.toString("ascii", offset, offset + 4) === "data")
      return data.subarray(offset + 8, offset + 8 + size);
    offset += 8 + size + size % 2;
  }
  assert.fail("WAV is missing audio data");
}

for (const law of reference.laws) {
  test(`bundled SoX uses native ${law.encoding} quantization in WAV, AU and raw`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    await writeFuseFile(fs, "/in.raw", input);
    for (const type of ["wav", "au", "raw"]) {
      const result = await shell.exec(`sox -D ${rawInput} -t ${type} -e ${law.encoding} -b 8 /out`);
      assert.equal(result.exitCode, 0, result.stderr);
      // The positive endpoint saturates during native 13/14-bit narrowing.
      assert.equal(result.stderr, "sox WARN sox: `/out' output clipped 1 samples; decrease volume?\n");
      assert.equal(payload(await readFuseFile(fs, "/out"), type).toString("hex"), law.encoded, type);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), input);

    // One-sample failures: PCM16 2 -> mu-law fe; PCM16 12 -> A-law d4.
    const minimal = Buffer.alloc(2);
    minimal.writeInt16LE(law.encoding === "mu-law" ? 2 : 12);
    await writeFuseFile(fs, "/in.raw", minimal);
    const result = await shell.exec(`sox -D ${rawInput} -t raw -e ${law.encoding} -b 8 /out`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), law.encoding === "mu-law" ? "fe" : "d4");
  });

  test(`bundled SoX decodes every ${law.encoding} codeword`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    await writeFuseFile(fs, "/in.raw", Uint8Array.from({ length: 256 }, (_, i) => i));
    const result = await shell.exec(`sox -D -t raw -r 8000 -c 1 -e ${law.encoding} -b 8 /in.raw -t raw -e signed-integer -b 16 -L /out`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), law.decoded);
  });
}

for (const stop of ["none", "input", "output", "operations", "memory", "work"] as const) {
  test(`bundled SoX G.711 respects ${stop} admission and releases shared memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const reason = new Error(`${stop} denied`);
    const stderr: Uint8Array[] = [], stdout: Uint8Array[] = [];
    let reserved = 0, peak = 0, checks = 0, read = false;
    const limits = stop === "input" ? { maxInputBytes: input.length - 1 }
      : stop === "output" ? { maxOutputBytes: reference.samples.length - 1 }
      : stop === "operations" ? { maxOperations: 1 } : {};
    const execution = createSoxCommand({ limits }).execute({
      command: "sox", args: ["-D", "-t", "raw", "-r", "8000", "-c", "1", "-e", "signed-integer", "-b", "16", "-L", "-", "-t", "raw", "-e", "mu-law", "-b", "8", "-"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(5000),
      stdin: (async function* () { read = true; yield input; })(),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      checkBudget() { checks++; if (stop === "work" && read) throw reason; },
      memoryBudget: { reserve(bytes) {
        if (stop === "memory") throw reason;
        reserved += bytes;
        peak = Math.max(peak, reserved);
        let released = false;
        return () => { assert.ok(!released); released = true; reserved -= bytes; };
      } }
    });
    if (stop === "memory" || stop === "work") await assert.rejects(async () => execution, error => error === reason);
    else {
      const result = await execution;
      assert.equal(result.exitCode, stop === "none" ? 0 : 1, Buffer.concat(stderr).toString());
      if (stop === "none") assert.equal(Buffer.concat(stdout).toString("hex"), reference.laws[0]!.encoded);
      else assert.ok(Buffer.concat(stderr).toString().includes("limit exceeded"));
    }
    if (stop !== "none") assert.equal(Buffer.concat(stdout).length, 0);
    assert.ok(checks > 0);
    if (stop !== "memory") assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}
