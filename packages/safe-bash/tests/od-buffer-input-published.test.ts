import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createOdCommand, odCommands } from "../src/commands/od/index.js";
import { Shell } from "../src/shell/index.js";

// Recorded GNU od -An -tx1 -w8 output for bytes 00 through 1f.
const expected = " 00 01 02 03 04 05 06 07\n 08 09 0a 0b 0c 0d 0e 0f\n" +
  " 10 11 12 13 14 15 16 17\n 18 19 1a 1b 1c 1d 1e 1f\n";
const input = Uint8Array.from({ length: 32 }, (_, i) => i);

for (const reused of [false, true]) {
  test(`bundled od owns previous rows from ${reused ? "reused" : "whole"} Buffers`, { timeout: 5000 }, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const bytes = reused ? Buffer.alloc(8) : Buffer.from(input);
    for (let execution = 0; execution < 2; execution++) {
      let stdout = "", stderr = "";
      const result = await createOdCommand().execute({
        command: "od", args: createCommandArguments(["-An", "-tx1", "-w8"]).args,
        cwd: "/", env: {}, fs, signal: AbortSignal.timeout(5000),
        stdin: (async function* () {
          if (!reused) { yield bytes; return; }
          for (const offset of [0, 8, 16, 24]) {
            bytes.set(input.subarray(offset, offset + 8));
            yield bytes;
          }
        })(),
        stdout: { async write(chunk) { await setImmediate(); stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.equal(stdout, expected);
      assert.deepEqual(Uint8Array.from(bytes), reused ? input.subarray(24) : input);
    }
  });
}

for (const kind of ["Buffer", "Uint8Array"]) {
  test(`Shell od preserves whole ${kind} input across two executions`, { timeout: 5000 }, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(odCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    const bytes = kind === "Buffer" ? Buffer.from(input) : new Uint8Array(input);
    for (let execution = 0; execution < 2; execution++) {
      let stdout = "";
      const result = await shell.exec("od -An -tx1 -w8", {
        stdin: bytes, signal: AbortSignal.timeout(5000),
        stdout: { async write(chunk) { await setImmediate(); stdout += new TextDecoder().decode(chunk); } },
      });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(stdout, expected);
      assert.equal(result.stdout, expected);
      assert.deepEqual(Uint8Array.from(bytes), input);
    }
  });

  for (const repeated of [false, true]) {
    test(`Shell od compares reused ${kind} rows with ${repeated ? "repeated" : "distinct"} bytes`, { timeout: 5000 }, async t => {
      const fs = createMemoryFuseFileSystem();
      const shell = new Shell({ fs, cwd: "/" }).use(odCommands());
      t.after(async () => { await shell.dispose(); await fs.destroy(); });
      const bytes = kind === "Buffer" ? Buffer.alloc(8) : new Uint8Array(8);
      let stdout = "";
      const result = await shell.exec("od -An -tx1 -w8", {
        signal: AbortSignal.timeout(5000),
        stdin: (async function* () {
          for (const offset of repeated ? [0, 0, 0, 24] : [0, 8, 16, 24]) {
            const row = input.subarray(offset, offset + 8);
            bytes.set(row);
            yield bytes;
            assert.deepEqual(Uint8Array.from(bytes), row);
          }
        })(),
        stdout: { async write(chunk) { await setImmediate(); stdout += new TextDecoder().decode(chunk); } },
      });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(stdout, repeated ? " 00 01 02 03 04 05 06 07\n*\n 18 19 1a 1b 1c 1d 1e 1f\n" : expected);
      assert.equal(result.stdout, stdout);
    });
  }
}
