import { expect, it, onTestFinished } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync, runIdentifyCli, runIdentifyCliSync } from "./index.js";
import { PdfDocument } from "@poe-code/pdf-ast";

const document = PdfDocument.create();
document.addPage([60, 45]).setRawContentStream("1 0 0 rg 10 15 20 20 re f");
const input = document.save();
for (const mode of ["sync", "buffered", "retained", "command"] as const) {
  it(`applies PDF background at read time and preserves normal image alpha (${mode})`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.pdf", input);
    const png = encodeImage(decodeImage(undefined, { create: { width: 1, height: 1, channels: 4, background: "#ff000080" } }), { format: "png" }).data;
    await writeFuseFile(fs, "/in.png", png);
    const files = new Map([["/in.pdf", input], ["/in.png", png]]);
    for (const [args, expected] of [
      [["/in.pdf"], [255, 255, 255, 255]],
      [["-background", "none", "/in.pdf"], [0, 0, 0, 0]],
      [["-background", "blue", "/in.pdf"], [0, 0, 255, 255]],
      [["/in.pdf", "-background", "blue"], [255, 255, 255, 255]],
      [["-background", "none", "/in.pdf", "-background", "blue", "-alpha", "remove"], [0, 0, 255, 255]],
      [["-background", "blue", "/in.png"], [255, 0, 0, 128]]
    ] as const) {
      const argv = ["-density", "96", ...args, "/out.png"], commandArgs = createCommandArguments(argv);
      const result = mode === "sync" ? runMagickCliSync(argv, files) : mode === "buffered" ? await runMagickCli(argv, files)
        : mode === "retained" ? await runMagickCli(argv, { filesystem: fs, cwd: "/" })
        : await createMagickCommand().execute({ command: "magick", args: commandArgs.args, argumentValues: commandArgs, fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } });
      expect(result).toMatchObject({ exitCode: 0 });
      const image = decodeImage(mode === "sync" || mode === "buffered" ? files.get("/out.png")! : await readFuseFile(fs, "/out.png"));
      expect(Array.from(image.data.subarray(0, 4))).toEqual(expected);
      if (args.some(arg => arg === "/in.pdf")) {
        expect([image.width, image.height]).toEqual([80, 60]);
        expect(Array.from(image.data.subarray((20 * 80 + 20) * 4, (20 * 80 + 21) * 4))).toEqual([255, 0, 0, 255]);
      }
    }
  });
}

it("preserves output and clears PDF scratch when the command input budget is exceeded", async () => {
  const fs = createMemoryFuseFileSystem(), sentinel = new Uint8Array([9]);
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.pdf", input);
  await writeFuseFile(fs, "/out.png", sentinel);
  const args = createCommandArguments(["-background", "none", "/in.pdf", "/out.png"]);
  await expect(createMagickCommand({ limits: { maxInputBytes: input.length - 1 } }).execute({ command: "magick", args: args.args, argumentValues: args,
    fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  })).rejects.toThrow("input byte limit");
  expect(await readFuseFile(fs, "/out.png")).toEqual(sentinel);
  expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["in.pdf", "out.png"]);
});

it("identifies PDF pixels using the selected input background", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.pdf", input);
  const files = new Map([["/in.pdf", input]]);
  for (const [background, expected] of [["none", "0|0|0|0"], ["blue", "0|0|1|1"], ["white", "1|1|1|1"]]) {
    const args = ["-background", background!, "-format", "%[fx:p.r]|%[fx:p.g]|%[fx:p.b]|%[fx:p.a]", "/in.pdf"];
    expect(runIdentifyCliSync(args, files)).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
    expect(await runIdentifyCli(args, { filesystem: fs, cwd: "/" })).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
  }
});
