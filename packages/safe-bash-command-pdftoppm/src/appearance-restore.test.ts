import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, dictSet, decodePng } from "@poe-code/pdf-ast";
import { expect, it } from "vitest";
import { createPdftoppmCommand, runPdftoppmCli, runPdftoppmCliSync } from "./index.js";

const numbers = (values: number[]) => cosArray(values.map(value => cosNumber(value)));
for (const variant of ["original", "blue", "moved", "overflow", "balanced", "nested", "unclosed", "hidden"]) {
  it(`keeps streamed annotation graphics scoped: ${variant}`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([200, 200]);
    const color = variant === "blue" ? "0 0 1" : "1 0 0";
    const size = variant === "overflow" ? 80 : 20;
    const prefix = variant === "balanced" ? "" : "Q Q ";
    const nested = variant === "nested" ? "q q 0 1 0 rg Q Q " : variant === "unclosed" ? "q q " : "";
    const position = variant === "moved" ? 120 : 100;
    dictSet(page.pageDict, "Annots", cosArray([cosDict({
      Type: cosName("Annot"), Subtype: cosName("Square"),
      Rect: numbers([position, position, position + 40, position + 40]),
      AP: cosDict({N: doc.cos.allocateObject(cosStream(cosDict({Type: cosName("XObject"), Subtype: cosName("Form"), BBox: numbers([0, 0, 40, 40])}),
        new TextEncoder().encode(`${prefix}${color} rg ${nested}0 0 ${size} ${size} re f`)))})
    })]));
    const pdf = doc.save();
    const argv = [...(variant === "hidden" ? ["-hide-annotations"] : []), "-png", "-r", "72", "-singlefile", "input.pdf", "page"];
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/tmp");
    await writeFuseFile(fs, "/input.pdf", pdf);
    const args = createCommandArguments(argv);
    let stderr = "";
    const result = await createPdftoppmCommand().execute({command: "pdftoppm", args: args.args, argumentValues: args, cwd: "/", env: {}, fs: fs,
      stdin: (async function*(){})(), signal: new AbortController().signal,
      stdout: {write: async () => {}}, stderr: {write: async value => {stderr += value;}}});
    expect(result.exitCode, stderr).toBe(0);
    const actual = decodePng(await readFuseFile(fs, "/page.png"));
    for (const run of [runPdftoppmCli, runPdftoppmCliSync]) {
      const files = new Map([["input.pdf", pdf]]);
      expect((await run(argv, files)).exitCode).toBe(0);
      expect(Buffer.from(actual.data).equals(Buffer.from(decodePng(files.get("page.png")!).data))).toBe(true);
    }
    const pixel = (x: number, y: number) => [...actual.data.subarray((y * actual.width + x) * 4, (y * actual.width + x) * 4 + 3)];
    expect(pixel(position + 10, 200 - position - 10)).toEqual(variant === "hidden" ? [255, 255, 255] : variant === "blue" ? [0, 0, 255] : [255, 0, 0]);
    expect(pixel(10, 190)).toEqual([255, 255, 255]);
    expect(pixel(position + 50, 200 - position - 10)).toEqual([255, 255, 255]);
    expect(await readFuseFile(fs, "/input.pdf")).toEqual(pdf);
    expect(await readFuseDirectory(fs, "/tmp")).toEqual([]);
  });
}
