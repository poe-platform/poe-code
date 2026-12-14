import { expect, it, onTestFinished } from "vitest";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodeImage, encodeImage, readImageMetadata } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["retained", "sync"] as const) {
  it.each([
    ["144x72", 144, 72, 0],
    ["72x144", 72, 144, 0],
    ["144", 144, 144, 0],
    ["72", 72, 72, 0],
    ["144x72", 144, 72, 90],
    ["72x144", 72, 144, 270],
  ] as const)(`${mode} preserves PDF geometry at %s DPI (%i x %i), rotation %i`, async (density, x, y, rotation) => {
    const document = PdfDocument.create();
    document.addPage([20, 30]).setRawContentStream("0 0 1 rg 0 0 20 30 re f");
    const page = document.addPage([120, 80]);
    page.setRotation(rotation);
    page.setRawContentStream("1 0 0 rg 0 0 120 80 re f 0 1 0 rg 0 0 60 40 re f");
    const bytes = document.save(), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map([["/pages.pdf", bytes], ["/out.pdf", new Uint8Array([1])]]);
    await writeFuseFile(fs, "/pages.pdf", bytes);
    await writeFuseFile(fs, "/out.pdf", new Uint8Array([1]));
    const args = ["-units", "PixelsPerInch", "-density", density, "/pages.pdf[1]", "-write", "/out.png", "/out.pdf"];
    const result = mode === "sync" ? runMagickCliSync(args, files) : await runMagickCli(args, { filesystem: fs, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const png = mode === "sync" ? files.get("/out.png")! : await readFuseFile(fs, "/out.png");
    const pdf = mode === "sync" ? files.get("/out.pdf")! : await readFuseFile(fs, "/out.pdf");
    const [width, height] = rotation === 0 ? [120, 80] : [80, 120];
    const metadata = readImageMetadata(png);
    expect([metadata.width, metadata.height]).toEqual([width! * x / 72, height! * y / 72]);
    expect(metadata.resolution?.unit).toBe("meter");
    expect(metadata.resolution!.x * 0.0254).toBeCloseTo(x, 1);
    expect(metadata.resolution!.y * 0.0254).toBeCloseTo(y, 1);
    const output = PdfDocument.load(pdf);
    expect(output.pageCount).toBe(1);
    expect([output.getPage(0).width, output.getPage(0).height]).toEqual([width, height]);
    const image = decodeImage(png);
    const pixel = (fx: number, fy: number) => Array.from(image.data.subarray((Math.floor(image.height * fy) * image.width + Math.floor(image.width * fx)) * 4, (Math.floor(image.height * fy) * image.width + Math.floor(image.width * fx)) * 4 + 3));
    const green = rotation === 90 ? [0.25, 0.25] : rotation === 270 ? [0.75, 0.75] : [0.25, 0.75];
    expect(pixel(green[0]!, green[1]!)).toEqual([0, 255, 0]);
    expect(pixel(1 - green[0]!, 1 - green[1]!)).toEqual([255, 0, 0]);
  });
}


it("applies PDF density through the command contract without resizing raster inputs", async () => {
  const document = PdfDocument.create();
  document.addPage([12, 8]);
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/input.pdf", document.save());
  const raster = encodeImage({ width: 12, height: 8, data: new Uint8Array(12 * 8 * 4).fill(255),
    format: "png", channels: 3, space: "srgb", depth: "uchar", density: 72, hasAlpha: false }, { format: "png" }).data;
  await writeFuseFile(fs, "/input.png", raster);
  for (const extension of ["pdf", "png"]) {
    let stderr = "";
    const args = createCommandArguments(["-units", "PixelsPerInch", "-density", "144x72", `/input.${extension}`, "/result.png"]);
    expect(await createMagickCommand().execute({ command: "magick", args: args.args, argumentValues: args,
      fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    })).toEqual({ exitCode: 0 });
    expect(stderr).toBe("");
    expect(readImageMetadata(await readFuseFile(fs, "/result.png"))).toMatchObject({ width: extension === "pdf" ? 24 : 12, height: 8 });
  }
});
