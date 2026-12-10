import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { expect, it } from "vitest";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, cosStream, dictSet, decodePng } from "@poe-code/pdf-ast";
import { createPdftoppmCommand, createPdftocairoCommand, runPdftoppmCli, runPdftoppmCliSync, runPdftocairoCli, runPdftocairoCliSync } from "./index.js";

const numbers = (values: number[]) => cosArray(values.map(n => cosNumber(n)));
for (const run of [runPdftoppmCli, runPdftoppmCliSync, runPdftocairoCli, runPdftocairoCliSync]) {
  for (const subtype of ["Line", "FreeText", "Text"]) {
    it(`${run.name} renders ${subtype} without AP and respects hiding`, async () => {
      const doc = PdfDocument.create(), page = doc.addPage([100, 100]);
      const annotation = cosDict({
        Type: cosName("Annot"), Subtype: cosName(subtype), Rect: numbers([10, 10, 90, 90]),
        L: numbers([20, 30, 80, 70]), ...(subtype === "FreeText" ? {} : {C: numbers(subtype === "Text" ? [1, 1, 0] : [0, 0, 1])}),
        Border: numbers([0, 0, 4]), Contents: cosString("Free text note"), DA: cosString("/Helv 12 Tf 0 0 1 rg"), Name: cosName("Note"), F: cosNumber(4),
      });
      dictSet(page.pageDict, "Annots", cosArray([annotation]));
      for (const mode of ["visible", "hide", "hidden", "transparent", "supplied"] as const) {
        const hide = mode === "hide";
        dictSet(annotation, "F", cosNumber(mode === "hidden" ? 2 : 4));
        dictSet(annotation, "CA", cosNumber(mode === "transparent" ? 0 : 1));
        if (mode === "supplied") dictSet(annotation, "AP", cosDict({N: cosStream(cosDict({Type: cosName("XObject"), Subtype: cosName("Form"), BBox: numbers([0,0,80,80])}), new TextEncoder().encode(" "))}));
        const source = doc.save();
        const files = new Map([["input.pdf", source]]);
        expect((await run([...(hide ? ["-hide-annotations"] : []), "-png", "-r", "72", "-singlefile", "input.pdf", "page"], files)).exitCode).toBe(0);
        const image = decodePng(files.get("page.png")!);
        let colored = 0;
        for (let y = 15; y < 85; y++) for (let x = 15; x < 85; x++) {
          const at = (y * 100 + x) * 4;
          if (image.data[at]! < 200 || image.data[at + 1]! < 200 || image.data[at + 2]! < 200) colored++;
        }
        if (mode === "visible") expect(colored).toBeGreaterThan(40);
        else expect(colored, mode).toBe(0);
        expect(files.get("input.pdf")).toEqual(source);
      }
    });
  }
}

const reviewPdf = new Uint8Array(readFileSync(new URL("../../safe-bash-rust/tests/fixtures/pdf-review-annotations.pdf", import.meta.url)));
for (const command of [createPdftoppmCommand(), createPdftocairoCommand()]) {
  it(`${command.name} renders all four review annotations through retained storage`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/tmp");
    await writeFuseFile(fs, "/input.pdf", reviewPdf);
    const args = createCommandArguments(["-png", "-r", "72", "-singlefile", "/input.pdf", "/page"]);
    let stderr = "";
    const result = await command.execute({command: command.name, args: args.args, argumentValues: args, cwd: "/", env: {}, fs: fs, stdin: (async function*(){})(), signal: new AbortController().signal, stdout: {write: async () => {}}, stderr: {write: async s => {stderr += s;}}});
    expect(result.exitCode, stderr).toBe(0);
    const bitmap = decodePng(await readFuseFile(fs, "/page.png"));
    for (const [name,x0,y0,x1,y1] of [["Line",20,60,200,90],["FreeText",22,25,198,43],["Text",250,160,270,180],["Square",20,100,100,150]] as const) {
      let count = 0;
      for (let y=y0;y<y1;y++) for (let x=x0;x<x1;x++) {
        const at=((199-y)*300+x)*4;
        if (bitmap.data[at]!<200 || bitmap.data[at+1]!<200 || bitmap.data[at+2]!<200) count++;
      }
      // FreeText's interior excludes the border: the glyphs themselves must paint.
      expect(count, name).toBeGreaterThan(80);
    }
    expect(await readFuseFile(fs, "/input.pdf")).toEqual(reviewPdf);
  });
}
