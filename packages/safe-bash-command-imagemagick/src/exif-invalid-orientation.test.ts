import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts";
import { createMagickCommand, runConvertCli, runConvertCliSync, runIdentifyCli, runIdentifyCliSync, runMagickCli, runMagickCliSync } from "./index.js";

const format = "%[orientation]/%[EXIF:Orientation]/%wx%h";

async function jpeg(orientation: number | undefined) {
  const image = await sharp({ create: { width: 3, height: 2, channels: 3, background: "red" } }).jpeg().toBuffer();
  // Independent TIFF IFD0: a present profile with an optional SHORT orientation tag.
  const profile = new Uint8Array(78), view = new DataView(profile.buffer);
  profile.set([73, 73, 42, 0, 8, 0, 0, 0]);
  view.setUint16(8, 4, true);
  for (const [index, tag, type, value] of [
    [0, orientation === undefined ? 0x0131 : 0x0112, 3, orientation ?? 0],
    [1, 0x011a, 5, 62], [2, 0x011b, 5, 70], [3, 0x0128, 3, 2]
  ]) {
    const offset = 10 + index! * 12;
    view.setUint16(offset, tag!, true);
    view.setUint16(offset + 2, type!, true);
    view.setUint32(offset + 4, 1, true);
    view.setUint32(offset + 8, value!, true);
  }
  view.setUint32(62, 300, true); view.setUint32(66, 1, true);
  view.setUint32(70, 150, true); view.setUint32(74, 1, true);
  const comment = new TextEncoder().encode("Orientation QA");
  return Uint8Array.from([...image.subarray(0, 2), 255, 225, 0, profile.length + 8, 69, 120, 105, 102, 0, 0, ...profile,
    255, 254, 0, comment.length + 2, ...comment, ...image.subarray(2)]);
}

for (const mode of ["command", "buffered", "retained", "sync"] as const) {
  it.each([
    [undefined, "Undefined//3x2"], [1, "TopLeft/1/3x2"], [8, "LeftBottom/8/3x2"],
    [9, "Undefined/9/3x2"], [0, "Undefined/0/3x2"], [65535, "Undefined/65535/3x2"]
  ] as const)(`identifies the stored orientation independently of its enum (${mode}, %s)`, async (orientation, expected) => {
    const bytes = await jpeg(orientation), files = new Map([["/input.jpg", bytes]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.jpg", bytes);
    const args = ["-format", format, "/input.jpg"];
    let stdout = "", stderr = "";
    const argumentValues = createCommandArguments(["identify", ...args]);
    const result = mode === "command" ? await createMagickCommand().execute({
      command: "magick", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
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

for (const mode of ["command", "buffered", "retained", "sync"] as const) {
  for (const extension of ["png", "jpg"]) {
    it.each([undefined, 7])(`auto-orient preserves raw tag presence (${mode}, ${extension}, %s)`, async orientation => {
      const input = await jpeg(orientation), original = input.slice();
      const files = new Map([["/input.jpg", input]]), fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      await writeFuseFile(fs, "/input.jpg", input);
      const args = ["/input.jpg", "-auto-orient", "-format", "%[orientation]", "-write", "info:", `/output.${extension}`];
      let stdout = "", stderr = "";
      const argumentValues = createCommandArguments(args);
      const result = mode === "command" ? await createMagickCommand().execute({
        command: "magick", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      }) : mode === "sync" ? runMagickCliSync(args, files)
        : await runMagickCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
      expect({ ...result, stdout: "stdout" in result ? result.stdout : stdout, stderr: "stderr" in result ? result.stderr : stderr })
        .toEqual({ exitCode: 0, stdout: "TopLeft", stderr: "" });
      const output = mode === "command" || mode === "retained" ? await readFuseFile(fs, `/output.${extension}`) : files.get(`/output.${extension}`)!;
      const metadata = await sharp(output).metadata();
      expect(metadata.exif).toBeDefined();
      expect(metadata.resolution).toEqual(extension === "png" ? { x: 11811, y: 5905, unit: "meter" } : { x: 300, y: 150, unit: "inch" });
      expect((await runIdentifyCli(["-format", "%[EXIF:XResolution]/%[EXIF:YResolution]", "/output"], new Map([["/output", output]]))).stdout).toBe("300/1/150/1");
      expect((await runIdentifyCli(["-format", "%c", "/output"], new Map([["/output", output]]))).stdout).toBe("Orientation QA");
      if (extension === "png" && orientation === undefined) {
        expect(await sharp(output).raw().toBuffer()).toEqual(await sharp(input).raw().toBuffer());
      }
      const reopened = new Map([["/output", output]]);
      expect((await runIdentifyCli(["-format", "%[EXIF:Orientation]/%wx%h", "/output"], reopened)).stdout)
        .toBe(orientation === undefined ? "/3x2" : "1/2x3");
      expect(input).toEqual(original);
    });
  }
}

for (const sync of [false, true]) {
  for (const extension of ["png", "jpg"]) {
    it.each([[], ["+profile", "exif", "-auto-orient"], ["-strip", "-auto-orient"], ["-auto-orient", "-strip"]].map(options => ({ options })))(
      `preserves absence through copy and profile removal (sync=${sync}, ${extension}, $options)`, async ({ options }) => {
        const files = new Map([["/input.jpg", await jpeg(undefined)]]);
        const args = ["/input.jpg", ...options, `/output.${extension}`];
        expect(sync ? runMagickCliSync(args, files) : await runMagickCli(args, files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const metadata = await sharp(files.get(`/output.${extension}`)!).metadata();
        expect(metadata.exif !== undefined).toBe(options.length === 0);
        expect((await runIdentifyCli(["-format", "%[EXIF:Orientation]", `/output.${extension}`], files)).stdout).toBe("");
      }
    );
    it(`does not add a profile to untagged input (sync=${sync}, ${extension})`, async () => {
      const input = await sharp({ create: { width: 3, height: 2, channels: 3, background: "red" } }).jpeg().toBuffer();
      const files = new Map([["/input.jpg", input as Uint8Array]]);
      const args = ["/input.jpg", "-auto-orient", `/output.${extension}`];
      expect(sync ? runMagickCliSync(args, files) : await runMagickCli(args, files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      expect((await sharp(files.get(`/output.${extension}`)!).metadata()).exif).toBeUndefined();
    });
  }
}
