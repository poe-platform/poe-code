import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext, CommandDefinition } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createSoxCommand } from "../../src/commands/sox/index.js";
import { createSoxiCommand } from "../../src/commands/soxi/index.js";
import reference from "../fixtures/soxi-vox.json" with { type: "json" };

async function inspect(command: CommandDefinition, args: string[], fs: CommandContext["fs"], extra: Partial<CommandContext> = {}) {
  let stdout = "", stderr = "";
  const result = await command.execute({
    command: command.name, args: [...(command.name === "sox" ? ["--i"] : []), ...args],
    fs, cwd: "/", env: { LC_ALL: "C" }, stdin: (async function* () {})(), signal: AbortSignal.timeout(5000), ...extra,
    stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
    stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } }
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

// Recorded SoX 14.4.2, LC_ALL=C; only the native executable directory was removed.
// VOX is headerless 4-bit OKI ADPCM, with two samples per byte.
test("bundled soxi and sox --i inspect recorded Dialogic VOX inputs", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const file of reference.files) {
      const bytes = new Uint8Array(Buffer.from(file.hex, "hex"));
      await writeFuseFile(fs, "/clip.vox", bytes);
      for (const [flag, stdout] of Object.entries(file.stdout)) {
        assert.deepEqual(await inspect(createSoxiCommand(), [...(flag ? [flag] : []), "clip.vox"], fs),
          { exitCode: 0, stdout, stderr: file.stderr }, `soxi ${flag}, ${bytes.length * 2} samples`);
      }
      // Both entry points share the renderer; check report and rate forwarding.
      for (const flag of ["", "-r"] as const) {
        assert.deepEqual(await inspect(createSoxCommand(), [...(flag ? [flag] : []), "clip.vox"], fs),
          { exitCode: 0, stdout: file.stdout[flag], stderr: file.stderr.replaceAll("soxi WARN", "sox WARN") });
      }
      assert.deepEqual(await readFuseFile(fs, "/clip.vox"), bytes);
    }
  } finally { await fs.destroy(); }
});

test("VOX filename hints preserve RIFF WAV detection and quiet diagnostics", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    // Mono unsigned 8-bit RIFF PCM, one sample at 8000 Hz.
    const wav = Buffer.from("524946462600000057415645666d74201000000001000100401f0000401f00000100080064617461010000008000", "hex");
    for (const name of ["control.wav", "control.vox"]) await writeFuseFile(fs, `/${name}`, wav);
    await writeFuseFile(fs, "/clip.vox", Buffer.from(reference.files[0]!.hex, "hex"));
    for (const command of [createSoxiCommand(), createSoxCommand()]) {
      assert.deepEqual(await inspect(command, ["-r", "control.wav", "control.vox"], fs),
        { exitCode: 0, stdout: "8000\n8000\n", stderr: "" });
      assert.deepEqual(await inspect(command, ["-V0", "-r", "clip.vox"], fs),
        { exitCode: 0, stdout: "8000\n", stderr: "" });
    }
  } finally { await fs.destroy(); }
});

test("VOX metadata retains byte limits, work accounting and cancellation without decoding samples", async t => {
  const fs = createMemoryFuseFileSystem();
  try {
    const bytes = Buffer.from(reference.files[0]!.hex, "hex");
    await writeFuseFile(fs, "/clip.vox", bytes);
    for (const [limits, message] of [
      [{ maxInputBytes: bytes.length - 1 }, "Media input limit exceeded"],
      [{ maxOutputBytes: 1 }, "Media output limit exceeded"],
      [{ maxOperations: 1 }, "Media operation limit exceeded"]
    ] as const) {
      const result = await inspect(createSoxiCommand({ limits }), ["-r", "clip.vox"], fs);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes(message), result.stderr);
    }
    let readBytes = 0;
    const read = fs.read.bind(fs);
    t.mock.method(fs, "read", async (...args: Parameters<typeof read>) => {
      const data = await read(...args);
      readBytes += data.byteLength;
      return data;
    });
    const volumes: number[] = [];
    for (const length of [131072, 524288]) {
      await writeFuseFile(fs, "/large.vox", new Uint8Array(length));
      let inputBytes = 0, checks = 0;
      readBytes = 0;
      const result = await inspect(createSoxiCommand(), ["-s", "large.vox"], fs, {
        inputBudget: { maxBytes: 1024 * 1024, check(bytes) { inputBytes += bytes; } },
        checkBudget() { checks++; }
      });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, `${length * 2}\n`);
      assert.ok(readBytes > 0 && readBytes <= 65536, `read ${readBytes} bytes`);
      assert.ok(inputBytes >= readBytes, `accounted for ${inputBytes} of ${readBytes} bytes`);
      assert.ok(checks > 1);
      volumes.push(readBytes);
    }
    assert.equal(volumes[0], volumes[1], "metadata reads grew with sample payload");
    for (const stop of ["work", "cancellation"]) {
      const controller = new AbortController();
      const reason = new Error(`stop VOX ${stop}`);
      let inputRead = false;
      await assert.rejects(inspect(createSoxCommand(), ["-r", "clip.vox"], fs, {
        signal: controller.signal,
        inputBudget: { maxBytes: 1024, check() {
          inputRead = true;
          if (stop === "cancellation") controller.abort(reason);
        } },
        checkBudget() { if (stop === "work" && inputRead) throw reason; }
      }), error => error === reason);
      assert.equal(inputRead, true);
    }
  } finally { await fs.destroy(); }
});
