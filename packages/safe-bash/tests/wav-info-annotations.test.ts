import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { createSoxiCommand } from "../src/commands/soxi/index.js";
import { probeAudio } from "../src/audio-ast.js";

// Recorded SoX 14.4.2: LIST INFO is metadata, not an annotation, on either side of data.
// Mono PCM16, 80 silent samples at 8000 Hz; artist=Ada, title=Song, comment=hello.
for (const afterData of [false, true]) {
  test(`bundled inspection omits WAV INFO ${afterData ? "after" : "before"} data without losing metadata`, async () => {
    const format = Buffer.from("666d74201000000001000100401f0000803e000002001000", "hex");
    const info = Buffer.from("4c4953542c000000494e464f494152540400000041646100494e414d05000000536f6e67000049434d540600000068656c6c6f00", "hex");
    const data = Buffer.concat([Buffer.from("64617461a0000000", "hex"), Buffer.alloc(160)]);
    const input = Buffer.concat([Buffer.from("52494646f800000057415645", "hex"), format,
      ...(afterData ? [data, info] : [info, data])]);
    const tags = { artist: "Ada", title: "Song", comment: "hello" };
    assert.deepEqual(probeAudio(input).tags, tags);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.wav", input);
      for (const command of [createSoxCommand(), createSoxiCommand()]) {
        const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
        const result = await command.execute({ command: command.name,
          args: [...(command.name === "sox" ? ["--i"] : []), "-a", "input.wav"],
          cwd: "/", env: {}, fs, signal: AbortSignal.timeout(5000),
          stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
          stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
        });
        assert.deepEqual({ exitCode: result.exitCode, stdout: Buffer.concat(stdout).toString(),
          stderr: Buffer.concat(stderr).toString() }, { exitCode: 0, stdout: "", stderr: "" }, command.name);
        const retained = await readFuseFile(fs, "/input.wav");
        assert.deepEqual(Buffer.from(retained), input);
        assert.deepEqual(probeAudio(retained).tags, tags);
      }
    } finally { await fs.destroy(); }
  });
}
