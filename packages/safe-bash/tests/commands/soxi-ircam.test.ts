import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext, CommandDefinition } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createSoxCommand } from "../../src/commands/sox/index.js";
import { createSoxiCommand } from "../../src/commands/soxi/index.js";
import reports from "../fixtures/soxi-ircam/reports.json" with { type: "json" };

async function inspect(command: CommandDefinition, args: string[], fs: CommandContext["fs"], context: Partial<CommandContext> = {}) {
  let stdout = "", stderr = "";
  const result = await command.execute({
    command: command.name, args, fs, cwd: "/", env: { LC_ALL: "C" }, stdin: (async function* () {})(),
    signal: AbortSignal.timeout(5000),
    stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
    stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
    ...context
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

// SoX 14.4.2 recordings: sox -D -t s16 -L -c CHANNELS -r 8000 -
// -e signed-integer -b 16 FILE.sf. Mono/stereo, 32/128 frames.
// All reports are recorded native output; no reference executable runs here.
test("bundled SoXi and sox --i inspect IRCAM PCM headers and annotations", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const { args } of reports.filter(report => report.args.length === 1)) {
      const file = args[0]!;
      const bytes = readFileSync(new URL(`../fixtures/soxi-ircam/${file}`, import.meta.url));
      await writeFuseFile(fs, `/${file}`, bytes);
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
        new Uint8Array(readFileSync(new URL(`../fixtures/soxi-ircam/${file}`, import.meta.url))));
    }
    assert.deepEqual(await inspect(createSoxCommand(), ["--i", "-r", "sf-1-32.sf"], fs),
      { exitCode: 0, stdout: "8000\n", stderr: "" });
    await writeFuseFile(fs, "/recording.bin", await readFuseFile(fs, "/sf-2-32.sf"));
    assert.deepEqual(await inspect(createSoxCommand(), ["--i", "-s", "recording.bin"], fs),
      { exitCode: 0, stdout: "32\n", stderr: "" });
  } finally { await fs.destroy(); }
});

test("IRCAM inspection retains input, output and work limits", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = readFileSync(new URL("../fixtures/soxi-ircam/sf-1-32.sf", import.meta.url));
  try {
    await writeFuseFile(fs, "/recording.sf", bytes);
    for (const create of [createSoxiCommand, createSoxCommand]) {
      const args = create === createSoxCommand ? ["--i", "recording.sf"] : ["recording.sf"];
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
      const reason = new Error("inspection work budget exhausted");
      await assert.rejects(inspect(create(), args, fs, { checkBudget() { throw reason; } }), error => error === reason);
    }
    assert.deepEqual(await readFuseFile(fs, "/recording.sf"), new Uint8Array(bytes));
  } finally { await fs.destroy(); }
});

test("IRCAM inspection reads a bounded prefix without scanning PCM samples", async t => {
  const fs = createMemoryFuseFileSystem();
  try {
    const bytes = new Uint8Array(1024 + 1024 * 1024);
    bytes.set(readFileSync(new URL("../fixtures/soxi-ircam/sf-1-32.sf", import.meta.url)));
    await writeFuseFile(fs, "/large.sf", bytes);
    const read = fs.read.bind(fs);
    let readBytes = 0;
    t.mock.method(fs, "read", async (...args: Parameters<typeof read>) => {
      const data = await read(...args);
      readBytes += data.byteLength;
      return data;
    });
    assert.deepEqual(await inspect(createSoxiCommand(), ["-s", "large.sf"], fs),
      { exitCode: 0, stdout: "524288\n", stderr: "" });
    assert.ok(readBytes > 0 && readBytes <= 65536, `read ${readBytes} bytes`);
    readBytes = 0;
    assert.deepEqual(await inspect(createSoxCommand(), ["--i", "-s", "large.sf"], fs),
      { exitCode: 0, stdout: "524288\n", stderr: "" });
    assert.ok(readBytes > 0 && readBytes <= 65536, `read ${readBytes} bytes`);
  } finally { await fs.destroy(); }
});
