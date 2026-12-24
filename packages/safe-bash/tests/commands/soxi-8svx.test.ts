import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext, CommandDefinition } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createSoxCommand } from "../../src/commands/sox/index.js";
import { createSoxiCommand } from "../../src/commands/soxi/index.js";
import reports from "../fixtures/soxi-8svx/reports.json" with { type: "json" };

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

// SoX 14.4.2 recordings: sox -D -t s16 -L -c 1 -r 8000 -
// -e signed-integer -b 8 FILE.8svx, with 32 and 128 frames.
// ANNO is present in both inputs, but native inspection reports no annotations.
test("bundled SoXi inspects Amiga IFF 8SVX recordings", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const { args } of reports.filter(report => report.args.length === 1)) {
      const file = args[0]!;
      await writeFuseFile(fs, `/${file}`,
        readFileSync(new URL(`../fixtures/soxi-8svx/${file}`, import.meta.url)));
    }
    for (const { args, stdout } of reports) {
      assert.deepEqual(await inspect(createSoxiCommand(), args, fs),
        { exitCode: 0, stdout, stderr: "" }, `soxi ${args.join(" ")}`);
    }
    for (const { args, stdout } of reports.filter(report => report.args.length === 1)) {
      assert.deepEqual(await inspect(createSoxCommand(), ["--i", ...args], fs),
        { exitCode: 0, stdout, stderr: "" }, `sox --i ${args.join(" ")}`);
      const file = args[0]!;
      assert.deepEqual(await readFuseFile(fs, `/${file}`),
        new Uint8Array(readFileSync(new URL(`../fixtures/soxi-8svx/${file}`, import.meta.url))));
    }
  } finally { await fs.destroy(); }
});

test("8SVX inspection retains input, output and work limits", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = readFileSync(new URL("../fixtures/soxi-8svx/8svx-1-32.8svx", import.meta.url));
  try {
    await writeFuseFile(fs, "/recording.8svx", bytes);
    for (const create of [createSoxiCommand, createSoxCommand]) {
      const args = [...(create === createSoxCommand ? ["--i"] : []), "recording.8svx"];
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
    assert.deepEqual(await readFuseFile(fs, "/recording.8svx"), new Uint8Array(bytes));
  } finally { await fs.destroy(); }
});

test("8SVX inspection counts stereo frames without scanning the PCM payload", async t => {
  const fs = createMemoryFuseFileSystem();
  try {
    const bytes = new Uint8Array(100 + 1024 * 1024);
    bytes.set(readFileSync(new URL("../fixtures/soxi-8svx/8svx-1-32.8svx", import.meta.url)));
    const view = new DataView(bytes.buffer);
    view.setUint32(4, bytes.length - 8); // FORM length
    view.setUint32(20, 524288); // VHDR samples per channel
    view.setUint32(88, 6); // CHAN: left and right
    view.setUint32(96, 1048576); // BODY bytes, two planar 8-bit channels
    await writeFuseFile(fs, "/stereo.8svx", bytes);
    const read = fs.read.bind(fs);
    let readBytes = 0;
    t.mock.method(fs, "read", async (...args: Parameters<typeof read>) => {
      const data = await read(...args);
      readBytes += data.byteLength;
      return data;
    });
    assert.deepEqual(await inspect(createSoxiCommand(), ["-s", "stereo.8svx"], fs),
      { exitCode: 0, stdout: "524288\n", stderr: "" });
    assert.ok(readBytes > 0 && readBytes <= 65536, `read ${readBytes} bytes`);
    assert.deepEqual(await inspect(createSoxCommand(), ["--i", "-c", "stereo.8svx"], fs),
      { exitCode: 0, stdout: "2\n", stderr: "" });
  } finally { await fs.destroy(); }
});
