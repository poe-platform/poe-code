import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createSoxCommand } from "./index.js";

function wav(frames: number, rate: number, channels = 1): Buffer {
  const bytes = Buffer.alloc(44 + frames * channels * 2);
  bytes.write("RIFF");
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(channels, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * channels * 2, 28);
  bytes.writeUInt16LE(channels * 2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  return bytes;
}

// SoX 14.4.2 printf rounds exact binary64 ties to even. In particular,
// 120/8000 is below .015 even though multiplying it by 100 gives 1.5.
const fixtures = [
  { frames: 1, rate: 8, channels: 1, clock: "00:00:00.12", seconds: "0.125000" },
  { frames: 5, rate: 8, channels: 2, clock: "00:00:00.62", seconds: "0.625000" },
  { frames: 3, rate: 8, channels: 1, clock: "00:00:00.38", seconds: "0.375000" },
  { frames: 119, rate: 8000, channels: 1, clock: "00:00:00.01", seconds: "0.014875" },
  { frames: 120, rate: 8000, channels: 1, clock: "00:00:00.01", seconds: "0.015000" },
  { frames: 121, rate: 8000, channels: 1, clock: "00:00:00.02", seconds: "0.015125" },
  { frames: 1, rate: 128, channels: 2, clock: "00:00:00.01", seconds: "0.007812" },
  { frames: 3, rate: 128, channels: 1, clock: "00:00:00.02", seconds: "0.023438" },
  { frames: 401, rate: 8000, channels: 3, clock: "00:00:00.05", seconds: "0.050125" },
  { frames: 15359, rate: 256, channels: 1, clock: "00:00:60.00", seconds: "59.996094" }
];

it.each(["file", "stdin"])("rounds inspection durations and totals like printf from %s", async source => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const fixture of fixtures) {
      const input = wav(fixture.frames, fixture.rate, fixture.channels);
      await writeFuseFile(fs, "/input.wav", input);
      // Two half-length files exercise rounding after summing the durations.
      await writeFuseFile(fs, "/half.wav", wav(fixture.frames, fixture.rate * 2, fixture.channels));
      const path = source === "file" ? "/input.wav" : "-";
      const cases = [
        { args: ["-d", path], stdout: fixture.clock },
        { args: ["-D", path], stdout: fixture.seconds },
        { args: ["-Td", path], stdout: fixture.clock },
        { args: ["-TD", path], stdout: fixture.seconds },
        { args: ["-Td", "/half.wav", "/half.wav"], stdout: fixture.clock },
        { args: ["-TD", "/half.wav", "/half.wav"], stdout: fixture.seconds },
        { args: ["-D", "-s", path], stdout: String(fixture.frames) },
        { args: ["-s", "-D", path], stdout: fixture.seconds },
        { args: ["-Tdr", path], stdout: String(fixture.rate), stderr: "soxi: ignoring -T; n/a with other given option" }
      ];
      for (const row of cases) {
        let stdout = "", stderr = "";
        const result = await createSoxCommand().execute({
          command: "sox", args: ["--i", ...row.args], fs, cwd: "/", env: {},
          signal: new AbortController().signal,
          stdin: (async function* () {
            if (source === "stdin")
              for (let offset = 0; offset < input.length; offset += 71) yield input.subarray(offset, offset + 71);
          })(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        expect({ ...result, stdout, stderr }, `${fixture.frames}/${fixture.rate}: ${row.args.join(" ")}`)
          .toEqual({ exitCode: 0, stdout: row.stdout + "\n", stderr: row.stderr ?? "" });
      }
    }
  } finally { await fs.destroy(); }
});
