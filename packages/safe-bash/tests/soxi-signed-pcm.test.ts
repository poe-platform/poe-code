import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { createSoxiCommand } from "../src/commands/soxi/index.js";
import { encodeWav } from "../src/audio-ast.js";

// Recorded SoX 14.4.2 signed 8-bit PCM: 256 samples at 8000 Hz.
const input = Buffer.from(
  "e9eaebedeeeff1f2f4f5f6f8f9fafcfdff000103040607080a0b0c0e0f1112131516e9eaebedeeeff1f2f4f5f6f8f9fa" +
  "fcfdff000103040607080a0b0c0e0f1112131516e9eaebedeeeff1f2f4f5f6f8f9fafcfdff000103040607080a0b0c0e" +
  "0f1112131516e9eaebedeeeff1f2f4f5f6f8f9fbfcfdff000103040607080a0b0c0e0f1112131516e9eaebedeeeff1f2" +
  "f4f5f6f8f9fbfcfdff000103040607080a0b0c0e0f1112131516e9eaebedeeeff1f2f4f5f6f8f9fbfcfdff0001030406" +
  "07080a0b0c0e0f1112131516e9eaebedeeeff1f2f4f5f6f8f9fbfcfdff000103040607080a0b0c0e0f1112131516e9ea" +
  "ebedeeeff1f2f4f5f6f8f9fbfcfdff00", "hex");

for (const command of [createSoxiCommand(), createSoxCommand()]) {
  test(`bundled ${command.name} inspects signed PCM aliases by sample width and keeps WAV detection`, async () => {
    const fs = createMemoryFuseFileSystem();
    const widths = { s1: 1, s8: 1, sb: 1, s16: 2, s2: 2, sw: 2, s24: 3, s3: 3, s32: 4, s4: 4, sl: 4 };
    const files = Object.keys(widths).map(extension => `clip.${extension}`);
    const warnings = (file: string) =>
      `${command.name} WARN raw: \`${file}': sample rate not specified; trying 8kHz\n` +
      `${command.name} WARN raw: \`${file}': # channels not specified; trying mono\n`;
    try {
      for (const file of files) await writeFuseFile(fs, "/" + file, input);
      await writeFuseFile(fs, "/control.wav", encodeWav({ sampleRate: 44100, channels: [new Float64Array(1)] }));
      // Raw metadata counts whole samples, ignoring a partial 24-bit tail.
      for (const { args, stdout: expected, stderr: expectedError } of [
        {
          args: ["-s", ...files],
          stdout: Object.values(widths).map(width => `${Math.floor(input.length / width)}\n`).join(""),
          stderr: files.map(warnings).join("")
        },
        {
          args: ["-r", "clip.s1", "control.wav"],
          stdout: "8000\n44100\n",
          stderr: warnings("clip.s1")
        }
      ]) {
        let stdout = "", stderr = "";
        const result = await command.execute({
          command: command.name, args: [...(command.name === "sox" ? ["--i"] : []), ...args],
          cwd: "/", env: {}, fs, signal: AbortSignal.timeout(5000),
          stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.deepEqual({ exitCode: result.exitCode, stdout, stderr },
          { exitCode: 0, stdout: expected, stderr: expectedError }, args.join(" "));
      }
    } finally {
      await fs.destroy();
    }
  });
}
