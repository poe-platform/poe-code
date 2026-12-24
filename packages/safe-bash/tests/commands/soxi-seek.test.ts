import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext, CommandDefinition } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createSoxCommand } from "../../src/commands/sox/index.js";
import { createSoxiCommand } from "../../src/commands/soxi/index.js";

function recording(samples: number, format: "wav" | "extensible" | "au"): Uint8Array {
  const header = format === "au" ? 28 : format === "extensible" ? 68 : 44;
  const bytes = new Uint8Array(header + samples * 2);
  const view = new DataView(bytes.buffer);
  if (format === "au") {
    bytes.set(Buffer.from(".snd"));
    for (const [offset, value] of [[4, header], [8, samples * 2], [12, 3], [16, 8000], [20, 1]] as const)
      view.setUint32(offset, value);
  } else {
    bytes.set(Buffer.from("RIFF"));
    view.setUint32(4, bytes.length - 8, true);
    bytes.set(Buffer.from("WAVEfmt "), 8);
    view.setUint32(16, format === "extensible" ? 40 : 16, true);
    view.setUint16(20, format === "extensible" ? 0xfffe : 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, 8000, true);
    view.setUint32(28, 16000, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    if (format === "extensible") {
      view.setUint16(36, 22, true);
      view.setUint16(38, 16, true);
      bytes.set([1, 0, 0, 0, 0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113], 44);
    }
    bytes.set(Buffer.from("data"), header - 8);
    view.setUint32(header - 4, samples * 2, true);
  }
  return bytes;
}
async function inspect(command: CommandDefinition, args: string[], fs: CommandContext["fs"], extra: Partial<CommandContext> = {}) {
  let stdout = "", stderr = "";
  const result = await command.execute({
    command: command.name, args, fs, cwd: "/", env: { LC_ALL: "C" }, stdin: (async function* () {})(),
    signal: AbortSignal.timeout(5000), ...extra,
    stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
    stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } }
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

test("bundled soxi and sox --i skip growing WAV, extensible WAV and AU payloads", async t => {
  const fs = createMemoryFuseFileSystem();
  try {
    const read = fs.read.bind(fs);
    const reads: { offset: number; length: number }[] = [];
    t.mock.method(fs, "read", async (...args: Parameters<typeof read>) => {
      const data = await read(...args);
      reads.push({ offset: Number(args[2]), length: data.byteLength });
      return data;
    });
    for (const format of ["wav", "extensible", "au"] as const) {
      const volumes: { read: number; memory: number }[] = [];
      for (const samples of [131072, 524288]) {
        const name = format === "au" ? "audio.au" : "audio.wav";
        await writeFuseFile(fs, "/" + name, recording(samples, format));
        for (const create of [createSoxiCommand, createSoxCommand]) {
          for (const [flag, stdout] of [["-s", `${samples}\n`], ["-r", "8000\n"]] as const) {
            reads.length = 0;
            const args = [...(create === createSoxCommand ? ["--i"] : []), flag, name];
            let held = 0, peak = 0;
            assert.deepEqual(await inspect(create(), args, fs, {
              memoryBudget: { reserve(bytes) {
                held += bytes;
                peak = Math.max(peak, held);
                return () => { held -= bytes; };
              } }
            }), { exitCode: 0, stdout, stderr: "" });
            assert.equal(held, 0);
            assert.ok(peak > 0);
            const volume = reads.reduce((sum, entry) => sum + entry.length, 0);
            assert.ok(volume > 0 && volume <= 65536, `${format}: read ${volume} bytes`);
            assert.ok(reads.every(entry => entry.length === 0 || entry.offset + entry.length <= 65536), JSON.stringify(reads));
            volumes.push({ read: volume, memory: peak });
          }
        }
      }
      assert.deepEqual(volumes.slice(0, 4), volumes.slice(4), `${format}: reads grew with PCM payload`);
    }
  } finally { await fs.destroy(); }
});

test("scalar inspection preserves input limits, stream fallback and invalid-header failures", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const bytes = recording(131072, "wav");
    await writeFuseFile(fs, "/audio.wav", bytes);
    const invalid = bytes.slice(0, 44);
    invalid.set(Buffer.from("JUNK"), 12);
    await writeFuseFile(fs, "/invalid.wav", invalid);
    for (const create of [createSoxiCommand, createSoxCommand]) {
      const prefix = create === createSoxCommand ? ["--i"] : [];
      const limited = await inspect(create({ limits: { maxInputBytes: bytes.length - 1 } }), [...prefix, "-s", "audio.wav"], fs);
      assert.equal(limited.exitCode, 1);
      assert.equal(limited.stdout, "");
      assert.ok(limited.stderr.includes("Media input limit exceeded"), limited.stderr);
      assert.deepEqual(await inspect(create(), [...prefix, "-s", "-"], fs, { stdin: (async function* () { yield bytes; })() }),
        { exitCode: 0, stdout: "131072\n", stderr: "" });
      const malformed = await inspect(create(), [...prefix, "-s", "invalid.wav"], fs);
      assert.equal(malformed.exitCode, 1);
      assert.equal(malformed.stdout, "");
      assert.equal(malformed.stderr, `${create === createSoxCommand ? "sox" : "soxi"} FAIL formats: can't open input file \`invalid.wav': WAVE chunk fmt not found\n`);
    }
  } finally { await fs.destroy(); }
});

test("cancelling a retained audio read releases memory and the file handle", async t => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/audio.wav", recording(131072, "wav"));
    const read = fs.read.bind(fs), release = fs.release.bind(fs);
    let controller = new AbortController(), releases = 0;
    t.mock.method(fs, "read", async (...args: Parameters<typeof read>) => {
      const bytes = await read(...args);
      controller.abort(new Error("cancel audio inspection"));
      return bytes;
    });
    t.mock.method(fs, "release", async (...args: Parameters<typeof release>) => {
      releases++;
      return release(...args);
    });
    for (const create of [createSoxiCommand, createSoxCommand]) {
      controller = new AbortController();
      releases = 0;
      let held = 0;
      await assert.rejects(inspect(create(), [...(create === createSoxCommand ? ["--i"] : []), "-s", "audio.wav"], fs, {
        signal: controller.signal,
        memoryBudget: { reserve(bytes) { held += bytes; return () => { held -= bytes; }; } }
      }), { message: "cancel audio inspection" });
      assert.equal(held, 0);
      assert.ok(releases > 0);
    }
  } finally { await fs.destroy(); }
});
