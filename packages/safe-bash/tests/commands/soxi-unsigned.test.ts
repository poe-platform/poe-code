import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext, CommandDefinition } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createSoxCommand } from "../../src/commands/sox/index.js";
import { createSoxiCommand } from "../../src/commands/soxi/index.js";
import reference from "../fixtures/soxi-unsigned.json" with { type: "json" };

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

function warnings(command: string, file: string): string {
  return `${command} WARN raw: \`${file}': sample rate not specified; trying 8kHz\n` +
    `${command} WARN raw: \`${file}': # channels not specified; trying mono\n`;
}

// SoX 14.4.2, LC_ALL=C: recorded unsigned PCM at 256 and 512 samples.
// Aliases have identical input bytes; only filename/type changes in the output.
test("bundled soxi and sox --i inspect every unsigned PCM suffix", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const { name, hex, outputs } of reference.files) {
      const bytes = new Uint8Array(Buffer.from(hex, "hex"));
      for (const alias of reference.aliases[name as keyof typeof reference.aliases]) {
        await writeFuseFile(fs, `/${alias}`, bytes);
        for (const command of [createSoxiCommand(), createSoxCommand()]) {
          assert.deepEqual(await inspect(command, [alias], fs), {
            exitCode: 0, stdout: outputs[""].replace(name, alias), stderr: warnings(command.name, alias)
          }, `${command.name} ${alias}: ${bytes.length} bytes`);
        }
        assert.deepEqual(await readFuseFile(fs, `/${alias}`), bytes);
      }
      // The renderer is shared by both invocation forms and all suffix aliases.
      for (const [flag, stdout] of Object.entries(outputs)) {
        if (!flag) continue;
        assert.deepEqual(await inspect(createSoxiCommand(), [flag, name], fs),
          { exitCode: 0, stdout, stderr: warnings("soxi", name) }, `${flag} ${name}`);
      }
    }
  } finally { await fs.destroy(); }
});

test("unsigned inspection preserves WAV detection and warning verbosity", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const { hex } = reference.files[0]!;
    await writeFuseFile(fs, "/clip.fssd", Buffer.from(hex, "hex"));
    // Mono unsigned 8-bit RIFF PCM, one sample at 8000 Hz.
    const wav = Buffer.from("524946462600000057415645666d74201000000001000100401f0000401f00000100080064617461010000008000", "hex");
    await writeFuseFile(fs, "/control.wav", wav);
    await writeFuseFile(fs, "/control.u4", wav);
    for (const command of [createSoxiCommand(), createSoxCommand()]) {
      assert.deepEqual(await inspect(command, ["-r", "clip.fssd", "control.wav", "control.u4"], fs),
        { exitCode: 0, stdout: "8000\n8000\n8000\n", stderr: warnings(command.name, "clip.fssd") });
      assert.deepEqual(await inspect(command, ["-V0", "-r", "clip.fssd"], fs),
        { exitCode: 0, stdout: "8000\n", stderr: "" });
    }
  } finally { await fs.destroy(); }
});

test("unsigned inspection preserves byte and operation limits", async () => {
  const fs = createMemoryFuseFileSystem();
  const { name, hex } = reference.files[0]!;
  const bytes = new Uint8Array(Buffer.from(hex, "hex"));
  try {
    await writeFuseFile(fs, `/${name}`, bytes);
    for (const [limits, message] of [
      [{ maxInputBytes: bytes.length - 1 }, "Media input limit exceeded"],
      [{ maxOutputBytes: 1 }, "Media output limit exceeded"],
      [{ maxOperations: 1 }, "Media operation limit exceeded"]
    ] as const) {
      const result = await inspect(createSoxiCommand({ limits }), ["-r", name], fs);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes(message), result.stderr);
    }
    assert.deepEqual(await readFuseFile(fs, `/${name}`), bytes);
  } finally { await fs.destroy(); }
});

test("unsigned inspection skips growing PCM payloads and preserves owner accounting", async t => {
  const fs = createMemoryFuseFileSystem();
  try {
    const read = fs.read.bind(fs);
    let readBytes = 0;
    t.mock.method(fs, "read", async (...args: Parameters<typeof read>) => {
      const bytes = await read(...args);
      readBytes += bytes.byteLength;
      return bytes;
    });
    const volumes: number[] = [];
    for (const samples of [131072, 524288]) {
      await writeFuseFile(fs, "/large.u4", new Uint8Array(samples * 4));
      let inputBytes = 0, checks = 0;
      readBytes = 0;
      assert.deepEqual(await inspect(createSoxiCommand(), ["-s", "large.u4"], fs, {
        inputBudget: { maxBytes: 4 * 1024 * 1024, check(bytes) { inputBytes += bytes; } },
        checkBudget() { checks++; }
      }), { exitCode: 0, stdout: `${samples}\n`, stderr: warnings("soxi", "large.u4") });
      assert.ok(readBytes > 0 && readBytes <= 65536, `read ${readBytes} bytes`);
      assert.ok(inputBytes >= readBytes, `accounted for ${inputBytes} of ${readBytes} input bytes`);
      assert.ok(checks > 1);
      volumes.push(readBytes);
    }
    assert.equal(volumes[0], volumes[1], "metadata reads grew with PCM payload");
    const reason = new Error("owner stopped metadata inspection");
    await assert.rejects(inspect(createSoxiCommand(), ["-s", "large.u4"], fs, {
      checkBudget() { throw reason; }
    }), error => error === reason);
  } finally { await fs.destroy(); }
});

test("unsigned inspection propagates cancellation during input", async t => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const reason = new Error("cancel unsigned inspection");
  try {
    await writeFuseFile(fs, "/clip.u1", Buffer.from(reference.files[0]!.hex, "hex"));
    const read = fs.read.bind(fs);
    t.mock.method(fs, "read", async (...args: Parameters<typeof read>) => {
      const bytes = await read(...args);
      controller.abort(reason);
      return bytes;
    });
    await assert.rejects(inspect(createSoxCommand(), ["-r", "clip.u1"], fs,
      { signal: controller.signal }), error => error === reason);
  } finally { await fs.destroy(); }
});
