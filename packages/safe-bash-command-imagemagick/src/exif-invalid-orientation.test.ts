import { expect, it } from "vitest";
import sharp from "@poe-code/image-ast";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts";
import { createMagickCommand, runConvertCli, runConvertCliSync, runIdentifyCli, runIdentifyCliSync } from "./index.js";

const format = "%[orientation]/%[EXIF:Orientation]/%wx%h";

async function jpeg(orientation: number | undefined) {
  const image = await sharp({ create: { width: 3, height: 2, channels: 3, background: "red" } }).jpeg().toBuffer();
  // Independent TIFF IFD0: a present profile with an optional SHORT orientation tag.
  const profile = new Uint8Array(26), view = new DataView(profile.buffer);
  profile.set([73, 73, 42, 0, 8, 0, 0, 0]);
  if (orientation !== undefined) {
    view.setUint16(8, 1, true);
    view.setUint16(10, 274, true);
    view.setUint16(12, 3, true);
    view.setUint32(14, 1, true);
    view.setUint16(18, orientation, true);
  }
  return Uint8Array.from([...image.subarray(0, 2), 255, 225, 0, 34, 69, 120, 105, 102, 0, 0, ...profile, ...image.subarray(2)]);
}

for (const mode of ["command", "buffered", "retained", "sync"] as const) {
  it.each([
    [undefined, "Undefined//3x2"], [1, "TopLeft/1/3x2"], [8, "LeftBottom/8/3x2"],
    [9, "Undefined/9/3x2"], [0, "Undefined/0/3x2"], [65535, "Undefined/65535/3x2"]
  ] as const)(`identifies the stored orientation independently of its enum (${mode}, %s)`, async (orientation, expected) => {
    const bytes = await jpeg(orientation), files = new Map([["/input.jpg", bytes]]), fs = new MemoryFileSystem();
    await fs.writeFile("/input.jpg", bytes);
    const args = ["-format", format, "/input.jpg"];
    let stdout = "", stderr = "";
    const argumentValues = createCommandArguments(["identify", ...args]);
    const result = mode === "command" ? await createMagickCommand().execute({
      command: "magick", args: argumentValues.args, argumentValues, fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }) : mode === "sync" ? runIdentifyCliSync(args, files)
      : await runIdentifyCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
    expect({ ...result, stdout: "stdout" in result ? result.stdout : stdout, stderr: "stderr" in result ? result.stderr : stderr })
      .toEqual({ exitCode: 0, stdout: expected, stderr: orientation === undefined ? "identify: unknown image property '%[EXIF:Orientation]'\n" : "" });
  });
}

for (const sync of [false, true]) {
  it.each([
    [[], "Undefined/9/3x2"], [["-auto-orient"], "TopLeft/1/3x2"], [["-strip"], "Undefined//3x2"]
  ])(`preserves, resets or strips an invalid raw tag in PNG output (sync=${sync}, %s)`, async (options, expected) => {
    const files = new Map([["/input.jpg", await jpeg(9)]]);
    const args = ["/input.jpg", ...options, "/output.png"];
    expect(sync ? runConvertCliSync(args, files) : await runConvertCli(args, files))
      .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    expect(await runIdentifyCli(["-format", format, "/output.png"], files))
      .toEqual({ exitCode: 0, stdout: expected, stderr: options.includes("-strip") ? "identify: unknown image property '%[EXIF:Orientation]'\n" : "" });
  });
}

it("does not invent a missing tag from explicit pixel orientation", async () => {
  expect(await runConvertCli(["/input.jpg", "-orient", "RightTop", "-format", format, "info:"], new Map([["/input.jpg", await jpeg(undefined)]])))
    .toEqual({ exitCode: 0, stdout: "RightTop//3x2", stderr: "magick: unknown image property '%[EXIF:Orientation]'\n" });
});

it.each([
  [["-auto-orient"], "TopLeft/1/3x2"],
  [["-set", "EXIF:Orientation", "4"], "Undefined/4/3x2"],
  [["-set", "EXIF:Orientation", "4", "+set", "EXIF:Orientation"], "Undefined/9/3x2"]
])("queries an invalid tag after metadata operations: %s", async (options, expected) => {
  expect(await runConvertCli(["/input.jpg", ...options, "-format", format, "info:"], new Map([["/input.jpg", await jpeg(9)]])))
    .toEqual({ exitCode: 0, stdout: expected, stderr: "" });
});
