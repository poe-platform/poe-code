import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext, CommandDefinition } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createSoxCommand } from "../../src/commands/sox/index.js";
import { createSoxiCommand } from "../../src/commands/soxi/index.js";
import reference from "../fixtures/soxi-aifc.json" with { type: "json" };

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

test("bundled soxi and sox --i report the recorded AIFF-C type for both suffixes", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const { hex, result } of reference.cases) {
      const bytes = Buffer.from(hex, "hex");
      for (const name of ["clip.aifc", "clip.aiffc"]) {
        await writeFuseFile(fs, `/${name}`, bytes);
        for (const create of [createSoxiCommand, createSoxCommand])
          assert.deepEqual(await inspect(create(), ["-t", name], fs), result);
        assert.deepEqual(await readFuseFile(fs, `/${name}`), new Uint8Array(bytes));
      }
    }
    await writeFuseFile(fs, "/control.aiff", Buffer.from("464f524d0000003041494646434f4d4d000000120001000000010010400bfa0000000000000053534e440000000a00000000000000000000", "hex"));
    // Mono unsigned 8-bit RIFF PCM, one sample at 16000 Hz.
    await writeFuseFile(fs, "/control.wav", Buffer.from("524946462600000057415645666d74201000000001000100803e0000803e00000100080064617461010000008000", "hex"));
    for (const create of [createSoxiCommand, createSoxCommand]) {
      assert.deepEqual(await inspect(create(), ["-t", "control.aiff"], fs), { exitCode: 0, stdout: "aiff\n", stderr: "" });
      assert.deepEqual(await inspect(create(), ["-r", "control.wav"], fs), { exitCode: 0, stdout: "16000\n", stderr: "" });
    }
  } finally { await fs.destroy(); }
});

test("AIFF-C type inspection retains input limits, work accounting and cancellation", async t => {
  const fs = createMemoryFuseFileSystem();
  try {
    const bytes = Buffer.from(reference.cases[0]!.hex, "hex");
    await writeFuseFile(fs, "/clip.aifc", bytes);
    for (const [limits, message] of [
      [{ maxInputBytes: bytes.length - 1 }, "Media input limit exceeded"],
      [{ maxOperations: 1 }, "Media operation limit exceeded"]
    ] as const) {
      const result = await inspect(createSoxiCommand({ limits }), ["-t", "clip.aifc"], fs);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes(message), result.stderr);
    }
    const reason = new Error("owner stopped AIFF-C inspection");
    await assert.rejects(inspect(createSoxiCommand(), ["-t", "clip.aifc"], fs, {
      checkBudget() { throw reason; }
    }), error => error === reason);
    const read = fs.read.bind(fs), controller = new AbortController();
    t.mock.method(fs, "read", async (...args: Parameters<typeof read>) => {
      const data = await read(...args);
      controller.abort(reason);
      return data;
    });
    await assert.rejects(inspect(createSoxCommand(), ["-t", "clip.aifc"], fs,
      { signal: controller.signal }), error => error === reason);
  } finally { await fs.destroy(); }
});

test("AIFF-C type inspection reads bounded headers as the sample payload grows", async t => {
  const fs = createMemoryFuseFileSystem();
  try {
    const read = fs.read.bind(fs);
    let readBytes = 0;
    t.mock.method(fs, "read", async (...args: Parameters<typeof read>) => {
      const data = await read(...args);
      readBytes += data.byteLength;
      return data;
    });
    const volumes: { read: number; memory: number }[] = [];
    for (const samples of [131072, 524288]) {
      // Extend the recorded COMM/SSND payload while preserving its AIFC header.
      const bytes = Buffer.alloc(86 + samples * 2);
      Buffer.from(reference.cases[0]!.hex, "hex").copy(bytes);
      bytes.writeUInt32BE(bytes.length - 8, 4);
      bytes.writeUInt32BE(samples, 34);
      bytes.writeUInt32BE(8 + samples * 2, 74);
      await writeFuseFile(fs, "/clip.aifc", bytes);
      readBytes = 0;
      let held = 0, peak = 0;
      assert.deepEqual(await inspect(createSoxiCommand(), ["-t", "clip.aifc"], fs, {
        memoryBudget: { reserve(size) {
          held += size;
          peak = Math.max(peak, held);
          return () => { held -= size; };
        } }
      }), reference.cases[0]!.result);
      assert.equal(held, 0);
      assert.ok(peak > 0);
      assert.ok(readBytes > 0 && readBytes <= 65536, `read ${readBytes} bytes`);
      volumes.push({ read: readBytes, memory: peak });
    }
    assert.deepEqual(volumes[0], volumes[1]);
  } finally { await fs.destroy(); }
});
