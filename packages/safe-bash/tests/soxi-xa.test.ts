import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import type { CommandContext, CommandDefinition } from "../src/contracts/index.js";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { createSoxiCommand } from "../src/commands/soxi/index.js";
import { encodeWav } from "../src/audio-ast.js";

// Recorded SoX 14.4.2, LC_ALL=C: XAI with one silent ADPCM block and XAJ
// with two blocks, following src/xa.c. Inspection leaves sample count unknown;
// decoding would yield 28 and 56 mono samples respectively.
const fixtures = [
  "584149003800000001000100401f0000803e000002001000000000000000000000000000000000",
  "58414a007000000001000100401f0000803e000002001000000000000000000000000000000000000000000000000000000000000000"
];
const report = "\nInput File     : 'clip.xa'\nChannels       : 1\nSample Rate    : 8000\nPrecision      : 16-bit\nSample Encoding: 16-bit Signed Integer PCM\n\n";

async function inspect(command: CommandDefinition, args: string[], fs: CommandContext["fs"], context: Partial<CommandContext> = {}) {
  let stdout = "", stderr = "";
  const result = await command.execute({
    command: command.name, args: [...(command.name === "sox" ? ["--i"] : []), ...args],
    fs, cwd: "/", env: { LC_ALL: "C" }, stdin: (async function* () {})(), signal: AbortSignal.timeout(5000),
    stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
    stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
    ...context
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

test("bundled SoXi inspects XAI and XAJ headers like native SoX", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const hex of fixtures) {
      const bytes = Buffer.from(hex, "hex");
      await writeFuseFile(fs, "/clip.xa", bytes);
      // Exercise the shared renderer's recorded matrix once.
      for (const [flag, stdout] of [
        ["", report], ["-t", "xa\n"], ["-r", "8000\n"], ["-c", "1\n"],
        ["-s", "0\n"], ["-D", "0.000000\n"], ["-d", "00:00:00.00\n"],
        ["-b", "16\n"], ["-B", "0\n"], ["-e", "Signed Integer PCM\n"], ["-a", ""]
      ] as const) {
        assert.deepEqual(await inspect(createSoxiCommand(), [...(flag ? [flag] : []), "clip.xa"], fs),
          { exitCode: 0, stdout, stderr: "" }, `soxi ${flag} clip.xa`);
      }
      for (const args of [["clip.xa"], ["-r", "clip.xa"]]) {
        assert.deepEqual(await inspect(createSoxCommand(), args, fs),
          { exitCode: 0, stdout: args.length === 1 ? report : "8000\n", stderr: "" });
      }
      assert.deepEqual(await readFuseFile(fs, "/clip.xa"), new Uint8Array(bytes));
    }
    await writeFuseFile(fs, "/control.wav", encodeWav({ sampleRate: 44100, channels: [new Float64Array(1)] }));
    for (const command of [createSoxiCommand(), createSoxCommand()]) {
      assert.deepEqual(await inspect(command, ["-r", "control.wav"], fs),
        { exitCode: 0, stdout: "44100\n", stderr: "" });
    }
  } finally { await fs.destroy(); }
});

test("XA inspection preserves byte limits, work accounting and cancellation", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = Buffer.from(fixtures[0]!, "hex");
  try {
    await writeFuseFile(fs, "/clip.xa", bytes);
    for (const create of [createSoxiCommand, createSoxCommand]) {
      for (const [limits, message] of [
        [{ maxInputBytes: bytes.length - 1 }, "Media input limit exceeded"],
        [{ maxOutputBytes: 1 }, "Media output limit exceeded"],
        [{ maxOperations: 1 }, "Media operation limit exceeded"]
      ] as const) {
        const result = await inspect(create({ limits }), ["-r", "clip.xa"], fs);
        assert.equal(result.exitCode, 1);
        assert.ok(result.stderr.includes(message), result.stderr);
        assert.ok(Buffer.byteLength(result.stdout) <= ("maxOutputBytes" in limits ? limits.maxOutputBytes : 0));
      }
      const controller = new AbortController();
      const reason = new Error("cancel XA inspection");
      await assert.rejects(inspect(create(), ["-r", "clip.xa"], fs, {
        signal: controller.signal,
        inputBudget: { maxBytes: 1024, check() { controller.abort(reason); } }
      }), error => error === reason);
      assert.deepEqual(await inspect(create(), ["-r", "clip.xa"], fs),
        { exitCode: 0, stdout: "8000\n", stderr: "" });
    }
    assert.deepEqual(await readFuseFile(fs, "/clip.xa"), new Uint8Array(bytes));
  } finally { await fs.destroy(); }
});

test("XA inspection reads bounded headers without decoding ADPCM blocks", async t => {
  const fs = createMemoryFuseFileSystem();
  try {
    const bytes = new Uint8Array(24 + 15 * 100000);
    bytes.set(Buffer.from(fixtures[0]!, "hex"));
    new DataView(bytes.buffer).setUint32(4, 28 * 2 * 100000, true);
    await writeFuseFile(fs, "/clip.xa", bytes);
    const read = fs.read.bind(fs);
    let readBytes = 0;
    t.mock.method(fs, "read", async (...args: Parameters<typeof read>) => {
      const data = await read(...args);
      readBytes += data.byteLength;
      return data;
    });
    for (const command of [createSoxiCommand(), createSoxCommand()]) {
      readBytes = 0;
      assert.deepEqual(await inspect(command, ["clip.xa"], fs),
        { exitCode: 0, stdout: report, stderr: "" });
      assert.ok(readBytes > 0 && readBytes <= 65536, `read ${readBytes} bytes`);
    }
  } finally { await fs.destroy(); }
});
