import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import type { CommandDefinition } from "safe-bash-contracts";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { createSoxiCommand } from "../src/commands/soxi/index.js";
import { probeAudio } from "../src/audio-ast.js";

// Recorded SoX 14.4.2 outputs for 800 mono PCM16 samples at 8000 Hz.
for (const [annotation, expected, comment] of [
  ["  Hello world  ", "  Hello world  \n", "Comment        : '  Hello world  '\n\n"],
  ["First\n", "First\n", "Comment        : 'First'\n\n"],
  ["", "", "Sample Encoding: 16-bit Signed Integer PCM\n\n"]
] as const) {
  test(`bundled AU inspection preserves ${JSON.stringify(annotation)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const offset = 24 + Math.ceil((annotation.length + 1) / 8) * 8;
    const bytes = Buffer.alloc(offset + 1600);
    bytes.write(".snd"); bytes.writeUInt32BE(offset, 4); bytes.writeUInt32BE(1600, 8);
    bytes.writeUInt32BE(3, 12); bytes.writeUInt32BE(8000, 16); bytes.writeUInt32BE(1, 20);
    bytes.write(annotation, 24);
    try {
      await writeFuseFile(fs, "/clip.au", bytes);
      const run = async (command: CommandDefinition, flags: string[]) => {
        let stdout = "", stderr = "";
        const result = await command.execute({
          command: command.name, args: [...(command.name === "sox" ? ["--i"] : []), ...flags, "clip.au"],
          cwd: "/", env: {}, fs, signal: AbortSignal.timeout(5000),
          stdin: (async function* () {})(),
          stdout: { async write(data) { stdout += new TextDecoder().decode(data); } },
          stderr: { async write(data) { stderr += new TextDecoder().decode(data); } }
        });
        return { exitCode: result.exitCode, stdout, stderr };
      };
      const factories = annotation.startsWith("  ") ? [createSoxiCommand, createSoxCommand] : [createSoxiCommand];
      for (const create of factories) {
        assert.deepEqual(await run(create(), ["-a"]), { exitCode: 0, stdout: expected, stderr: "" });
        const report = await run(create(), []);
        assert.equal(report.exitCode, 0, report.stderr);
        assert.equal(report.stderr, "");
        assert.ok(report.stdout.endsWith(comment), report.stdout);
        if (annotation.startsWith("  ")) {
          const rejected = await run(create({ limits: { maxOutputBytes: 15 } }), ["-a"]);
          assert.notEqual(rejected.exitCode, 0);
          assert.ok(Buffer.byteLength(rejected.stdout) <= 15);
          assert.deepEqual(await run(create({ limits: { maxOutputBytes: 16 } }), ["-a"]), {
            exitCode: 0, stdout: expected, stderr: ""
          });
        }
      }
      assert.deepEqual(probeAudio(bytes).tags, annotation ? { comment: expected.slice(0, -1) } : {});
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/clip.au")), bytes);
    } finally { await fs.destroy(); }
  });
}
