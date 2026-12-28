import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { createSoxCommand } from "./index.js";

// SoX 14.4.2 str_time takes whole minutes before rounding the remaining seconds.
it.each(["file", "stdin"])("preserves inspection clock boundaries through %s", async (route) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const fixtures = [
    { name: "before", samples: 15358, rate: 256, clock: "00:00:59.99" },
    { name: "minute", samples: 15359, rate: 256, clock: "00:00:60.00" },
    { name: "exact", samples: 15360, rate: 256, clock: "00:01:00.00" },
    { name: "half", samples: 15359, rate: 512, clock: "00:00:30.00" },
    { name: "hour", samples: 921599, rate: 256, clock: "00:59:60.00" },
    { name: "exact-hour", samples: 921600, rate: 256, clock: "01:00:00.00" }
  ];
  for (const { name, samples, rate, clock } of fixtures) {
    const bytes = encodeWav({ sampleRate: rate, channels: [new Float64Array(samples)] }, { bitsPerSample: 16 });
    const path = `/${name}.wav`;
    await writeFuseFile(fs, path, bytes);
    const operand = route === "file" ? path : "-";
    const seconds = (samples / rate).toFixed(6);
    const cases = [
      { args: ["-d"], stdout: clock + "\n" },
      { args: ["-Td"], stdout: clock + "\n" },
      { args: ["-s"], stdout: samples + "\n" },
      { args: ["-D"], stdout: seconds + "\n" },
      { args: ["-D", "-d"], stdout: clock + "\n" },
      { args: ["-d", "-D"], stdout: seconds + "\n" },
      { args: ["-Tdr"], stdout: rate + "\n", stderr: "soxi: ignoring -T; n/a with other given option" }
    ];
    if (route === "file" && name === "half") cases.push(
      { args: ["-Td", path], stdout: "00:00:60.00\n" },
      { args: ["-Ts", path], stdout: "30718.000000\n" },
      { args: ["-TD", path], stdout: "59.996094\n" }
    );
    for (const { args, stdout: expected, stderr: expectedError = "" } of cases) {
      let stdout = "", stderr = "";
      const result = await createSoxCommand().execute({
        command: "sox", args: ["--i", ...args, operand], cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: (async function* () {
          if (route === "stdin")
            for (let offset = 0; offset < bytes.length; offset += 71) yield bytes.subarray(offset, offset + 71);
        })(),
        stdout: { async write(data) { stdout += new TextDecoder().decode(data); } },
        stderr: { async write(data) { stderr += new TextDecoder().decode(data); } }
      });
      expect({ exitCode: result.exitCode, stdout, stderr }, `${name}: ${args.join(" ")}`).toEqual({
        exitCode: 0, stdout: expected, stderr: expectedError
      });
    }
    expect(await readFuseFile(fs, path)).toEqual(bytes);
  }
});
