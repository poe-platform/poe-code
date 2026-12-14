import { expect, it, onTestFinished } from "vitest";
import { PdfDocument, cosNumber, dictSet } from "@poe-code/pdf-ast";
import { decodeImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync, runIdentifyCli, runIdentifyCliSync } from "./index.js";

for (const mode of ["sync", "retained", "command"] as const) {
  it(`propagates PDF CropBox through conversion and identify (${mode})`, async () => {
    const document = PdfDocument.create(), page = document.addPage([12, 8]);
    page.setCropBox(2, 1, 10, 7);
    page.setRawContentStream("1 0 0 rg 2 1 8 6 re f");
    const bytes = document.save(), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.pdf", bytes);
    const files = new Map([["/in.pdf", bytes]]);
    for (const options of [[], ["-define", "pdf:use-cropbox=true"], ["-define", "pdf:use-cropbox=false"], ["-define", "pdf:use-cropbox"], ["-define", "pdf:use-cropbox=true", "+define", "pdf:use-cropbox"]]) {
      const crop = options.length === 2 && (options[1]!.endsWith("=true") || options[1] === "pdf:use-cropbox");
      const argv = ["-density", "72", ...options, "/in.pdf", "/out.png"];
      let stderr = "";
      const args = createCommandArguments(argv);
      const result = mode === "sync" ? runMagickCliSync(argv, files) : mode === "retained" ? await runMagickCli(argv, { filesystem: fs, cwd: "/" })
        : await createMagickCommand().execute({ command: "magick", args: args.args, argumentValues: args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
      expect(result).toMatchObject({ exitCode: 0 });
      expect(stderr).toBe("");
      const image = decodeImage(mode === "sync" ? files.get("/out.png")! : await readFuseFile(fs, "/out.png"));
      expect([image.width, image.height]).toEqual(crop ? [8, 6] : [12, 8]);
      if (crop) expect(Array.from(image.data.subarray(0, 4))).toEqual([255, 0, 0, 255]);
      if (mode !== "command") for (const ping of [[], ["-ping"], ["+ping"]]) {
        const identify = [...ping, ...options, "-format", "%wx%h", "/in.pdf"];
        expect(mode === "sync" ? runIdentifyCliSync(identify, files) : await runIdentifyCli(identify, { filesystem: fs, cwd: "/" }))
          .toEqual({ exitCode: 0, stdout: crop ? "8x6" : "12x8", stderr: "" });
      }
    }
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(mode === "sync" ? ["in.pdf"] : ["in.pdf", "out.png"]);
  });
}

it("enforces the PDF input byte limit before replacing output", async () => {
  const document = PdfDocument.create();
  document.addPage([12, 8]).setCropBox(2, 1, 10, 7);
  const bytes = document.save(), sentinel = new Uint8Array([9]), fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.pdf", bytes);
  await writeFuseFile(fs, "/out.png", sentinel);
  const args = createCommandArguments(["-define", "pdf:use-cropbox=true", "/in.pdf", "/out.png"]);
  await expect(createMagickCommand({ limits: { maxInputBytes: bytes.length - 1 } }).execute({ command: "magick", args: args.args, argumentValues: args,
    fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  })).rejects.toThrow("input byte limit");
  expect(await readFuseFile(fs, "/out.png")).toEqual(sentinel);
  expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["in.pdf", "out.png"]);
});

it("keeps rotated CropBox identify dimensions aligned with conversion at asymmetric density", async () => {
  const document = PdfDocument.create(), page = document.addPage([12, 8]);
  page.setCropBox(2, 1, 10, 7); page.setRotation(90);
  dictSet(page.pageDict, "UserUnit", cosNumber(2));
  const bytes = document.save(), files = new Map([["/in.pdf", bytes]]), fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.pdf", bytes);
  const options = ["-density", "144x72", "-define", "pdf:use-cropbox=true"];
  expect(await runMagickCli([...options, "/in.pdf", "/out.png"], { filesystem: fs, cwd: "/" })).toMatchObject({ exitCode: 0 });
  expect(decodeImage(await readFuseFile(fs, "/out.png"))).toMatchObject({ width: 24, height: 16 });
  for (const ping of [[], ["-ping"], ["+ping"]]) {
    const argv = [...ping, ...options, "-format", "%wx%h;", "/in.pdf", "+define", "pdf:use-cropbox", "/in.pdf"];
    const expected = { exitCode: 0, stdout: "24x16;32x24;", stderr: "" };
    expect(runIdentifyCliSync(argv, files)).toEqual(expected);
    expect(await runIdentifyCli(argv, { filesystem: fs, cwd: "/" })).toEqual(expected);
  }
});
