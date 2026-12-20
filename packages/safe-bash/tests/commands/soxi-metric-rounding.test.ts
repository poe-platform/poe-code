import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createSoxCommand } from "../../src/commands/sox/index.js";
import { createSoxiCommand } from "../../src/commands/soxi/index.js";
import reference from "../fixtures/soxi-metric-rounding.json" with { type: "json" };

// Recorded SoX 14.4.2 outputs: 78.25 kbit/s -> 78.2k, and
// 4445/4525 bytes -> 4.44k/4.52k. No native processes run in this test.
for (const command of [createSoxiCommand(), createSoxCommand()]) {
  test(`bundled ${command.name} rounds bitrate and file-size ties to even`, async () => {
    const fs = createMemoryFuseFileSystem();
    async function run(args: string[]) {
      let stdout = "", stderr = "";
      const result = await command.execute({
        command: command.name, args: [...(command.name === "sox" ? ["--i"] : []), ...args],
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      return { exitCode: result.exitCode, stdout, stderr };
    }
    try {
      if (command.name === "soxi") {
        // Change only FLAC STREAMINFO's 20-bit sample rate. The 626-byte
        // file's rates fall just below/above the 78250 bit/s rounding tie.
        for (const [rate, expected] of [[15999, "78.2k\n"], [16001, "78.3k\n"]] as const) {
          const bytes = Buffer.from(reference.files[0]!.hex, "hex");
          bytes.writeUIntBE((rate << 4) | (bytes[20]! & 15), 18, 3);
          await writeFuseFile(fs, "/adjacent.flac", bytes);
          assert.deepEqual(await run(["-B", "adjacent.flac"]),
            { exitCode: 0, stdout: expected, stderr: "" }, String(rate));
          assert.ok(bytes.equals(await readFuseFile(fs, "/adjacent.flac")));
        }
      }
      for (const { name, hex, report, bitrate } of reference.files) {
        const bytes = Buffer.from(hex, "hex");
        await writeFuseFile(fs, `/${name}`, bytes);
        assert.deepEqual(await run(["-B", name]),
          { exitCode: 0, stdout: bitrate, stderr: "" }, name);
        assert.deepEqual(await run([name]),
          { exitCode: 0, stdout: report, stderr: "" }, name);
        assert.ok(bytes.equals(await readFuseFile(fs, `/${name}`)));
      }
    } finally {
      await fs.destroy();
    }
  });
}
