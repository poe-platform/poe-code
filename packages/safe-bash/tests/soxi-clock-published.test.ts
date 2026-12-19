import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { createSoxiCommand } from "../src/commands/soxi/index.js";
import { encodeWav } from "../src/audio-ast.js";

// SoX 14.4.2 src/sox.c str_time takes minutes before rounding seconds.
// 15359 frames at 256 Hz = 59.99609375 seconds: displayed as 00:00:60.00.
test("bundled SoXi preserves clock boundaries, scalar values and option selection", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = encodeWav({ sampleRate: 256, channels: [new Float64Array(15359)] }, { bitsPerSample: 16 });
  try {
    await writeFuseFile(fs, "/minute.wav", input);
    await writeFuseFile(fs, "/before.wav", encodeWav({ sampleRate: 256, channels: [new Float64Array(15358)] }, { bitsPerSample: 16 }));
    await writeFuseFile(fs, "/exact.wav", encodeWav({ sampleRate: 256, channels: [new Float64Array(15360)] }, { bitsPerSample: 16 }));
    await writeFuseFile(fs, "/half.wav", encodeWav({ sampleRate: 512, channels: [new Float64Array(15359)] }, { bitsPerSample: 16 }));
    const cases = [
      { args: ["-d", "/before.wav", "/minute.wav", "/exact.wav"], stdout: "00:00:59.99\n00:00:60.00\n00:01:00.00\n" },
      { args: ["-Td", "/minute.wav"], stdout: "00:00:60.00\n" },
      { args: ["-Td", "/half.wav", "/half.wav"], stdout: "00:00:60.00\n" },
      { args: ["-s", "/minute.wav"], stdout: "15359\n" },
      { args: ["-D", "/minute.wav"], stdout: "59.996094\n" },
      { args: ["-Ts", "/half.wav", "/half.wav"], stdout: "30718.000000\n" },
      { args: ["-TD", "/half.wav", "/half.wav"], stdout: "59.996094\n" },
      { args: ["-D", "-d", "/minute.wav"], stdout: "00:00:60.00\n" },
      { args: ["-d", "-D", "/minute.wav"], stdout: "59.996094\n" },
      { args: ["-Tdr", "/minute.wav"], stdout: "256\n", stderr: "soxi: ignoring -T; n/a with other given option" }
    ];
    for (const { args, stdout: expected, stderr: expectedError = "" } of cases) {
      let stdout = "", stderr = "";
      const result = await createSoxiCommand().execute({
        command: "soxi", args, cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.deepEqual({ exitCode: result.exitCode, stdout, stderr },
        { exitCode: 0, stdout: expected, stderr: expectedError }, args.join(" "));
    }
    assert.deepEqual(await readFuseFile(fs, "/minute.wav"), input);
  } finally {
    await fs.destroy();
  }
});

for (const command of [createSoxiCommand(), createSoxCommand()]) {
  test(`bundled ${command.name} preserves clock rounding through its inspection entry point`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = encodeWav({ sampleRate: 256, channels: [new Float64Array(15359)] }, { bitsPerSample: 16 });
    try {
      await writeFuseFile(fs, "/minute.wav", input);
      for (const option of ["-d", "-Td"]) {
        let stdout = "", stderr = "";
        const result = await command.execute({
          command: command.name,
          args: [...(command.name === "sox" ? ["--i"] : []), option, "/minute.wav"],
          cwd: "/", env: {}, fs, signal: new AbortController().signal,
          stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.deepEqual({ exitCode: result.exitCode, stdout, stderr },
          { exitCode: 0, stdout: "00:00:60.00\n", stderr: "" }, option);
      }
    } finally {
      await fs.destroy();
    }
  });
}
