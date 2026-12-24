import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../../src/commands/sox/index.js";
import { createSoxiCommand } from "../../src/commands/soxi/index.js";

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

// SoX 14.4.2 sox.c prints str_time with %.2f and duration seconds with %f.
// Exact binary ties round to even; 120/8000 is below the decimal .015 tie.
const fixtures = [
  { name: "eighth", bytes: wav(1, 8), option: "d", expected: "00:00:00.12\n" },
  { name: "five-eighths", bytes: wav(5, 8, 2), option: "d", expected: "00:00:00.62\n" },
  { name: "three-eighths", bytes: wav(3, 8), option: "d", expected: "00:00:00.38\n" },
  { name: "below-tie", bytes: wav(120, 8000), option: "d", expected: "00:00:00.01\n" },
  { name: "binary", bytes: wav(1, 128, 2), option: "D", expected: "0.007812\n" },
  { name: "binary-up", bytes: wav(3, 128), option: "D", expected: "0.023438\n" }
];

test("bundled soxi rounds duration fields and totals to nearest even", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const fixture of fixtures) await writeFuseFile(fs, `/${fixture.name}.wav`, fixture.bytes);
    await writeFuseFile(fs, "/ordinary.wav", wav(401, 8000, 3));
    const cases = [
      ...fixtures.flatMap(fixture => ["", "T"].map(total => ({
        args: [`-${total}${fixture.option}`, `/${fixture.name}.wav`], expected: fixture.expected, stderr: ""
      }))),
      { args: ["-D", "/ordinary.wav"], expected: "0.050125\n", stderr: "" },
      { args: ["-d", "/ordinary.wav"], expected: "00:00:00.05\n", stderr: "" },
      { args: ["-D", "-s", "/ordinary.wav"], expected: "401\n", stderr: "" },
      { args: ["-s", "-D", "/binary.wav"], expected: "0.007812\n", stderr: "" },
      { args: ["-Td", "/eighth.wav", "/five-eighths.wav"], expected: "00:00:00.75\n", stderr: "" },
      { args: ["-TD", "/eighth.wav", "/binary.wav"], expected: "0.132812\n", stderr: "" },
      { args: ["-Tr", "/eighth.wav"], expected: "8\n", stderr: "soxi: ignoring -T; n/a with other given option" }
    ];
    for (const { args, expected, stderr: expectedStderr } of cases) {
      let stdout = "", stderr = "";
      const result = await createSoxiCommand().execute({
        command: "soxi", args, fs, cwd: "/", env: {}, stdin: (async function* () {})(), signal: AbortSignal.timeout(5000),
        stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
        stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } }
      });
      assert.deepEqual({ exitCode: result.exitCode, stdout, stderr },
        { exitCode: 0, stdout: expected, stderr: expectedStderr }, args.join(" "));
    }
  } finally { await fs.destroy(); }
});

test("sox --i shares duration rounding for individual files and totals", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [fixture, option] of [[fixtures[0]!, "-d"], [fixtures[4]!, "-TD"]] as const) {
      await writeFuseFile(fs, "/input.wav", fixture.bytes);
      let stdout = "", stderr = "";
      const result = await createSoxCommand().execute({
        command: "sox", args: ["--i", option, "/input.wav"], fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(5000), stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
        stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } }
      });
      assert.deepEqual({ exitCode: result.exitCode, stdout, stderr },
        { exitCode: 0, stdout: fixture.expected, stderr: "" }, fixture.name);
    }
  } finally { await fs.destroy(); }
});
