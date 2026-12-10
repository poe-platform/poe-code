import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, runIdentifyCli, runIdentifyCliSync, runMagickCli } from "./index.js";

// Float32 grayscale TIFF containing -0.5, 0.25, 1.5, 2 before shifting.
const tiff = "49492a00080000000a0000010400010000000400000001010400010000000100000002010300010000002000000003010300010000000100000006010300010000000100000011010400010000008600000015010300010000000100000016010400010000000100000017010400010000001000000053010300010000000300000000000000000000bf0000803e0000c03f00000040";
const format = "%[min]|%[max]|%[fx:minima]|%[fx:maxima]";

for (const route of ["sync", "buffered", "filesystem", "command"] as const) {
  // Expected output from native ImageMagick Q16-HDRI, including empty channels.
  it.each([
    { name: "negative", shift: -4, options: [], expected: "-294908|-131070|-4.5|-2" },
    { name: "above one", shift: 4, options: [], expected: "229372|393210|3.5|6" },
    { name: "mixed sign", shift: 0, options: [], expected: "-32767.5|131070|-0.5|2" },
    { name: "integer", shift: undefined, options: [], expected: "16448|32896|0.25098|0.501961" },
    { name: "selected channel", shift: undefined, options: ["-channel", "Green"], expected: "24672|24672|0.376471|0.376471" },
    { name: "absent alpha channel", shift: undefined, options: ["-channel", "Alpha"], expected: "1.79769e+308|-1.79769e+308|2.7431e+303|-2.7431e+303" }
  ])(`${route}: formats $name extrema`, async ({ shift, options, expected }) => {
    const bytes = shift === undefined ? Buffer.from("P3\n1 1\n255\n64 96 128\n") : Buffer.from(tiff, "hex");
    if (shift !== undefined) for (let offset = 134; offset < bytes.length; offset += 4) bytes.writeFloatLE(bytes.readFloatLE(offset) + shift, offset);
    const path = shift === undefined ? "/input.ppm" : "/input.tiff";
    const files = new Map([[path, bytes]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, path, bytes);
    const args = [...options, "-format", format, path];
    let result;
    if (route === "sync") result = runIdentifyCliSync(args, files);
    else if (route !== "command") result = await runIdentifyCli(args, route === "buffered" ? files : { filesystem: fs, cwd: "/" });
    else {
      const argumentValues = createCommandArguments(args);
      let stdout = "", stderr = "";
      const status = await createIdentifyCommand().execute({
        command: "identify", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      result = { ...status, stdout, stderr };
    }
    expect(result).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
  });
}

// Native formatted extrema include masked pixels; FX statistics exclude them.
it.each([false, true])("preserves fully masked extrema (filesystem=%s)", async retained => {
  const bytes = Buffer.from(tiff, "hex");
  for (let offset = 134; offset < bytes.length; offset += 4) bytes.writeFloatLE(bytes.readFloatLE(offset) - 4, offset);
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/input.tiff", bytes);
  expect(await runMagickCli(["/input.tiff", "-read-mask", "xc:black", "-format", format, "info:"],
    retained ? { filesystem: fs, cwd: "/" } : new Map([["/input.tiff", bytes]])))
    .toEqual({ exitCode: 0, stdout: "-294908|-131070|2.7431e+303|-2.7431e+303", stderr: "" });
});
