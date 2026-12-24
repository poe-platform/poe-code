import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext, CommandDefinition } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createSoxCommand } from "../../src/commands/sox/index.js";
import { createSoxiCommand } from "../../src/commands/soxi/index.js";
import reference from "../fixtures/soxi-prc.json" with { type: "json" };

async function inspect(command: CommandDefinition, args: string[], fs: CommandContext["fs"]) {
  let stdout = "", stderr = "";
  const result = await command.execute({
    command: command.name, args, fs, cwd: "/", env: { LC_ALL: "C" }, stdin: (async function* () {})(),
    signal: AbortSignal.timeout(5000),
    stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
    stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } }
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

// Recorded with SoX 14.4.2: sox -D -t s16 -L -c 1 -r 8000 - FILE.prc.
// Three mono A-law recordings contain 64, 256 and 1024 frames respectively.
test("bundled SoXi reports Psion PRC metadata like native SoX", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [file, hex] of Object.entries(reference.files))
      await writeFuseFile(fs, `/${file}`, Buffer.from(hex, "hex"));
    for (const { args, stdout } of reference.reports) {
      assert.deepEqual(await inspect(createSoxiCommand(), args, fs),
        { exitCode: 0, stdout, stderr: "" }, `soxi ${args.join(" ")}`);
    }
    // The alias uses the same renderer; check its complete report for each input.
    for (const { args, stdout } of reference.reports.filter(report => report.args.length === 1)) {
      assert.deepEqual(await inspect(createSoxCommand(), ["--i", ...args], fs),
        { exitCode: 0, stdout, stderr: "" }, `sox --i ${args.join(" ")}`);
    }
    // Four stereo WAV frames contain eight interleaved samples. Keep the
    // existing container route and per-channel frame count alongside PRC.
    const wav = Buffer.from("524946463400000057415645666d74201000000001000200401f0000007d000004001000646174611000000000000000000000000000000000000000", "hex");
    await writeFuseFile(fs, "/control.wav", wav);
    assert.deepEqual(await inspect(createSoxiCommand(), ["-s", "control.wav"], fs),
      { exitCode: 0, stdout: "4\n", stderr: "" });
    assert.deepEqual(await inspect(createSoxCommand(), ["--i", "-r", "control.wav"], fs),
      { exitCode: 0, stdout: "8000\n", stderr: "" });
    const prc = Buffer.from(reference.files["prc-1-64.prc"], "hex");
    await writeFuseFile(fs, "/recording", prc);
    assert.deepEqual(await inspect(createSoxiCommand(), ["-r", "recording"], fs),
      { exitCode: 0, stdout: "8000\n", stderr: "" });
    prc[0] = 0;
    await writeFuseFile(fs, "/broken.prc", prc);
    for (const create of [createSoxiCommand, createSoxCommand]) {
      const result = await inspect(create(), [...(create === createSoxCommand ? ["--i"] : []), "broken.prc"], fs);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes("Not a Psion Record file"), result.stderr);
    }
    for (const [file, hex] of Object.entries(reference.files))
      assert.deepEqual(await readFuseFile(fs, `/${file}`), new Uint8Array(Buffer.from(hex, "hex")));
  } finally { await fs.destroy(); }
});

test("PRC inspection retains input, output and work limits", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = Buffer.from(reference.files["prc-1-64.prc"], "hex");
  try {
    await writeFuseFile(fs, "/recording.prc", bytes);
    for (const create of [createSoxiCommand, createSoxCommand]) {
      const args = [...(create === createSoxCommand ? ["--i"] : []), "recording.prc"];
      for (const [limits, message] of [
        [{ maxInputBytes: bytes.length - 1 }, "Media input limit exceeded"],
        [{ maxOutputBytes: 1 }, "Media output limit exceeded"],
        [{ maxOperations: 1 }, "Media operation limit exceeded"]
      ] as const) {
        const result = await inspect(create({ limits }), args, fs);
        assert.equal(result.exitCode, 1);
        assert.ok(Buffer.byteLength(result.stdout) <= ("maxOutputBytes" in limits ? limits.maxOutputBytes : 0));
        assert.ok(result.stderr.includes(message), result.stderr);
      }
    }
    assert.deepEqual(await readFuseFile(fs, "/recording.prc"), new Uint8Array(bytes));
  } finally { await fs.destroy(); }
});

test("PRC inspection reads bounded metadata without scanning A-law samples", async t => {
  const fs = createMemoryFuseFileSystem();
  try {
    const bytes = new Uint8Array(72 + 1024 * 1024);
    bytes.set(Buffer.from(reference.files["prc-1-64.prc"], "hex"));
    const header = new DataView(bytes.buffer);
    header.setUint32(52, bytes.length - 72, true); // Mono A-law sample count.
    header.setUint32(68, bytes.length - 72, true); // Sound data length.
    await writeFuseFile(fs, "/large.prc", bytes);
    const read = fs.read.bind(fs);
    let readBytes = 0;
    t.mock.method(fs, "read", async (...args: Parameters<typeof read>) => {
      const data = await read(...args);
      readBytes += data.byteLength;
      return data;
    });
    assert.deepEqual(await inspect(createSoxiCommand(), ["-s", "large.prc"], fs),
      { exitCode: 0, stdout: "1048576\n", stderr: "" });
    assert.ok(readBytes > 0 && readBytes <= 65536, `read ${readBytes} bytes`);
    readBytes = 0;
    assert.deepEqual(await inspect(createSoxCommand(), ["--i", "-r", "large.prc"], fs),
      { exitCode: 0, stdout: "8000\n", stderr: "" });
    assert.ok(readBytes > 0 && readBytes <= 65536, `read ${readBytes} bytes`);
  } finally { await fs.destroy(); }
});
