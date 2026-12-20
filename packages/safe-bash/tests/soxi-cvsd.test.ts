import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { createSoxiCommand } from "../src/commands/soxi/index.js";
import { encodeWav } from "../src/audio-ast.js";

// Recorded SoX 14.4.2: mono 8 kHz signed 16-bit inputs of 256 and 512 samples,
// converted with `sox -D -t s16 -L -c 1 -r 8000 - clip.<extension>`.
// CVSD inspection counts encoded bits; CVU omits CVSD's 2x oversampling.
const fixtures = [
  {
    cvs: "11047e55555555555545e05d55555555551506be55555555559522e0b7aaaaaaaacc54047e55555555555545e057555555555555047e55555555555545e05b55",
    cvu: "0074efde0368dbee0ea06dbb3b80b6edee00dab6bb0368dbee0ea06dbb3b80b6",
    cvsDuration: "00:00:00.06 = 512 samples ~ 4.8 CDDA sectors",
    cvuDuration: "00:00:00.03 = 256 samples ~ 2.4 CDDA sectors"
  },
  {
    cvs: "11047e55555555555545e05d55555555551506be55555555559522e0b7aaaaaaaacc54047e55555555555545e057555555555555047e55555555555545e05b55555555555504be55555555555545e05b55555555555504be55555555555551e05b55555555551505be55555555559522e0b7aaaaaacacc54047e555555555555",
    cvu: "0074efde0368dbee0ea06dbb3b80b6edee00dab6bb0368dbee0ea06dbb3b80b6edee00dab6bb0368dbee0ea06dbb3b80b6edee00dab6bb0368dbee0ea06dbb3b",
    cvsDuration: "00:00:00.13 = 1024 samples ~ 9.6 CDDA sectors",
    cvuDuration: "00:00:00.06 = 512 samples ~ 4.8 CDDA sectors"
  }
];

for (const command of [createSoxiCommand(), createSoxCommand()]) {
  test(`bundled ${command.name} inspects headerless CVSD profiles and preserves WAV detection`, async () => {
    const fs = createMemoryFuseFileSystem();
    const warning = `${command.name} WARN raw: \`clip.cvu': sample rate not specified; trying 8kHz\n`;
    async function run(args: string[]) {
      let stdout = "", stderr = "";
      const result = await command.execute({
        command: command.name, args: [...(command.name === "sox" ? ["--i"] : []), ...args],
        cwd: "/", env: {}, fs, signal: AbortSignal.timeout(5000),
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      return { exitCode: result.exitCode, stdout, stderr };
    }
    try {
      for (const fixture of fixtures) {
        for (const extension of ["cvs", "cvsd", "cvu"]) {
          const unfiltered = extension === "cvu";
          const bytes = Buffer.from(unfiltered ? fixture.cvu : fixture.cvs, "hex");
          const file = `clip.${extension}`;
          await writeFuseFile(fs, "/" + file, bytes);
          // Both commands share the report renderer; exercise the full reports once.
          if (command.name === "soxi") assert.deepEqual(await run([file]), {
            exitCode: 0,
            stdout: `\nInput File     : '${file}'\nChannels       : 1\nSample Rate    : 8000\nPrecision      : 16-bit\n` +
              `Duration       : ${unfiltered ? fixture.cvuDuration : fixture.cvsDuration}\n` +
              `File Size      : ${bytes.length}\nBit Rate       : 8.00k\nSample Encoding: 1-bit CVSD\n\n`,
            stderr: unfiltered ? warning : ""
          });
        }
      }
      await writeFuseFile(fs, "/control.wav", encodeWav({ sampleRate: 44100, channels: [new Float64Array(1)] }));
      assert.deepEqual(await run(["-r", "clip.cvs", "clip.cvsd", "clip.cvu", "control.wav"]), {
        exitCode: 0, stdout: "8000\n8000\n8000\n44100\n", stderr: warning
      });
      assert.deepEqual(await run(["-V0", "-r", "clip.cvu"]), { exitCode: 0, stdout: "8000\n", stderr: "" });
    } finally {
      await fs.destroy();
    }
  });
}
