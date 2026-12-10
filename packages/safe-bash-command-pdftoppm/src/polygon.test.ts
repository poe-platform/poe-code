import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, dictSet, decodePng } from "@poe-code/pdf-ast";
import { createPdftoppmCommand, runPdftoppmCli, runPdftoppmCliSync } from "./index.js";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "safe-bash-command-pdftotext";

const numbers = (values: number[]) => cosArray(values.map(n => cosNumber(n)));
const rgb = (image: ReturnType<typeof decodePng>, x: number, y: number) => [...image.data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 3)];
// Mozilla pdf.js issue20062.pdf, revision 9e2f31c8438ce32e38c4ef686c4698778315e708.
// SHA256: 3e672ffa739de89b375121387b971cebac0a14a4a661015ae5a2c072518094fa
const real = new Uint8Array(readFileSync(new URL("../../safe-bash-rust/tests/fixtures/pdf-polygon.pdf", import.meta.url)));

for (const html of [false, true]) for (const mode of ["async", "sync", "command"]) {
  it(`renders the Acrobat polygon through ${html ? "pdftohtml" : "pdftoppm"} ${mode}`, async () => {
    const args = html ? ["-c", "-s", "-noframes", "-zoom", "1", "input.pdf", "page.html"] : ["-png", "-r", "72", "-singlefile", "input.pdf", "page"];
    const output = html ? "page001.png" : "page.png";
    let bytes: Uint8Array;
    if (mode === "command") {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.pdf", real);
      const argumentValues = createCommandArguments(args);
      const command = html ? createPdftohtmlCommand() : createPdftoppmCommand();
      let stderr = "";
      const result = await command.execute({command: command.name, args: argumentValues.args, argumentValues, cwd: "/", env: {TMPDIR: "/scratch"}, fs:fs, stdin: (async function*(){})(), signal: new AbortController().signal, stdout: {write: async()=>{}}, stderr: {write: async s=>{stderr+=s;}}});
      expect(result.exitCode, stderr).toBe(0);
      expect(stderr).toBe("");
      bytes = await readFuseFile(fs, "/" + output);
      expect(await readFuseFile(fs, "/input.pdf")).toEqual(real);
    } else {
      const files = new Map([["input.pdf", real]]);
      const run = html ? mode === "sync" ? runPdftohtmlCliSync : runPdftohtmlCli : mode === "sync" ? runPdftoppmCliSync : runPdftoppmCli;
      const result = await run(args, files);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stderr).toBe("");
      bytes = files.get(output)!;
      expect(files.get("input.pdf")).toEqual(real);
    }
    const image = decodePng(bytes);
    expect(rgb(image, 500, 700)).toEqual([128, 255, 128]);
    expect(rgb(image, 100, 100)).toEqual([255, 255, 255]);
  });
}

for (const run of [runPdftoppmCli, runPdftoppmCliSync]) for (const subtype of ["Polygon", "PolyLine"]) {
  it(`${run.name} preserves ${subtype} geometry, fill, border, opacity and AP precedence`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([100, 100]);
    const annotation = cosDict({Subtype: cosName(subtype), Rect: numbers([10,90,90,10]), Vertices: numbers([20,20,80,20,80,80]), C: numbers([0,0,1]), IC: numbers([0,1,0]), CA: cosNumber(.5), Border: numbers([0,0,4])});
    dictSet(page.pageDict, "Annots", cosArray([annotation]));
    for (const mode of ["visible", "hide", "no-border", "supplied"]) {
      if (mode === "no-border") dictSet(annotation, "BS", cosDict({W:cosNumber(0)}));
      if (mode === "supplied") dictSet(annotation, "AP", cosDict({N:cosStream(cosDict({BBox:numbers([10,10,90,90])}), new TextEncoder().encode(" "))}));
      const files = new Map([["input.pdf", doc.save()]]);
      expect((await run([...(mode === "hide" ? ["-hide-annotations"] : []), "-png", "-r", "72", "-singlefile", "input.pdf", "page"], files)).exitCode).toBe(0);
      const image = decodePng(files.get("page.png")!);
      const filled = subtype === "Polygon" && (mode === "visible" || mode === "no-border");
      expect(rgb(image, 65, 60)).toEqual(filled ? [128,255,128] : [255,255,255]);
      expect(rgb(image, 50, 80)).toEqual(mode === "visible" ? [128,128,255] : [255,255,255]);
      // The diagonal is the closing edge, which an open PolyLine must omit.
      if (subtype === "Polygon" && mode === "visible") expect(rgb(image, 48, 50)[1]).toBeLessThan(200);
      else expect(rgb(image, 48, 50)).toEqual([255,255,255]);
    }
  });
}

for (const run of [runPdftoppmCli, runPdftoppmCliSync]) {
  it(`${run.name} retains the real polygon in scaled, gray and cropped exports`, async () => {
    for (const options of [["-scale-to", "1200"], ["-gray", "-r", "72"], ["-r", "144", "-x", "650", "-y", "1000", "-W", "574", "-H", "584"]]) {
      for (const hide of [false, true]) {
        const files = new Map([["input.pdf", real]]);
        const result = await run(["-png", "-singlefile", ...options, ...(hide ? ["-hide-annotations"] : []), "input.pdf", "page"], files);
        expect(result.exitCode, result.stderr).toBe(0);
        const image = decodePng(files.get("page.png")!);
        let colored = 0;
        for (let at = 0; at < image.data.length; at += 4) if (image.data[at]! < 240) colored++;
        if (hide) expect(colored).toBe(0);
        else expect(colored).toBeGreaterThan(1000);
        expect(files.get("input.pdf")).toEqual(real);
      }
    }
  });
}
