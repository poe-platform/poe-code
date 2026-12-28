import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { createSoxiCommand } from "./index.js";

it.each(["file", "stdin"])("preserves clock rounding through the published SoX dependency: %s", async (route) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const bytes = encodeWav({ sampleRate: 256, channels: [new Float64Array(15359)] }, { bitsPerSample: 16 });
  await writeFuseFile(fs, "/minute.wav", bytes);
  const operand = route === "file" ? "/minute.wav" : "-";
  const cases = [
    { args: ["-d"], stdout: "00:00:60.00\n" },
    { args: ["-Td"], stdout: "00:00:60.00\n" },
    { args: ["-s"], stdout: "15359\n" },
    { args: ["-D"], stdout: "59.996094\n" },
    { args: ["-D", "-d"], stdout: "00:00:60.00\n" },
    { args: ["-d", "-D"], stdout: "59.996094\n" },
    { args: ["-Tdr"], stdout: "256\n", stderr: "soxi: ignoring -T; n/a with other given option" }
  ];
  for (const { args, stdout: expected, stderr: expectedError = "" } of cases) {
    let stdout = "", stderr = "";
    const result = await createSoxiCommand().execute({
      command: "soxi", args: [...args, operand], cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: (async function* () {
        if (route === "stdin")
          for (let offset = 0; offset < bytes.length; offset += 71) yield bytes.subarray(offset, offset + 71);
      })(),
      stdout: { async write(data) { stdout += new TextDecoder().decode(data); } },
      stderr: { async write(data) { stderr += new TextDecoder().decode(data); } }
    });
    expect({ exitCode: result.exitCode, stdout, stderr }, args.join(" ")).toEqual({
      exitCode: 0, stdout: expected, stderr: expectedError
    });
  }
});
