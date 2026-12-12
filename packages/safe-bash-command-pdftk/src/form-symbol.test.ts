import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { expect, it } from "vitest";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli, runPdftkCliSync } from "./index.js";

for (const route of ["command", "async", "sync"] as const) {
  it.each(["symbol", "differences", "unsupported"])(`retains selected form font encoding through fill and flatten (${route}): %s`, async kind => {
    const doc = PdfDocument.create(), page = doc.addPage([260, 180]), control = doc.addPage([260, 180]);
    const font = doc.cos.allocateObject(cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName(kind === "symbol" ? "Symbol" : "Helvetica"),
      ...(kind === "symbol" ? {} : { Encoding: kind === "differences" ? cosDict({ BaseEncoding: cosName("WinAnsiEncoding"), Differences: cosArray([cosNumber(40), cosName("edieresis"), cosName("Euro"), cosNumber(128), cosName(".notdef"), cosNumber(235), cosName(".notdef")]) }) : cosName("WinAnsiEncoding") }) }));
    const field = doc.cos.allocateObject(cosDict({ FT: cosName("Tx"), T: cosString("field"), Subtype: cosName("Widget"), Rect: cosArray([30, 80, 230, 150].map(v => cosNumber(v))) }));
    dictSet(page.pageDict, "Annots", cosArray([field]));
    dictSet(control.pageDict, "Contents", doc.cos.allocateObject(cosStream(new TextEncoder().encode("0 0 1 rg 0 0 260 180 re f\n"), { compress: false })));
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([field]), DA: cosString("/Selected 16 Tf"), DR: cosDict({ Font: cosDict({ Selected: font }) }) }));
    const value = kind === "differences" ? "Zoë €" : "ΑΒΓ", input = doc.save(), sentinel = new TextEncoder().encode("keep");
    const files = new Map([["in.pdf", input], ["fields.xfdf", new TextEncoder().encode(`<xfdf><fields><field name="field"><value>${value}</value></field></fields></xfdf>`)], ["out.pdf", sentinel]]);
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
    const execute = async (args: string[]) => {
      if (route !== "command") return (route === "sync" ? runPdftkCliSync : runPdftkCli)(args, files);
      const carrier = createCommandArguments(args), stderr: Uint8Array[] = [];
      const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
      return { ...result, stderr: Buffer.concat(stderr).toString() };
    };
    for (const args of [
      ["in.pdf", "fill_form", "fields.xfdf", "output", "filled.pdf"],
      ["filled.pdf", "output", "out.pdf", "flatten"],
      ["in.pdf", "fill_form", "fields.xfdf", "output", "out.pdf", "flatten"]
    ]) {
      if (kind === "unsupported" && args[0] === "filled.pdf") continue;
      const result = await execute(args);
      if (kind === "unsupported") {
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("cannot encode");
        expect(route === "command" ? await readFuseFile(fs, "/out.pdf") : files.get("out.pdf")).toEqual(sentinel);
      } else {
        expect(result.exitCode, result.stderr).toBe(0);
        const outputName = args[args.indexOf("output") + 1]!;
        const output = PdfDocument.load(route === "command" ? await readFuseFile(fs, `/${outputName}`) : files.get(outputName)!);
        expect(output.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join("")).toBe(value);
        expect(output.getPage(1).evaluateDisplayList()).toEqual(doc.getPage(1).evaluateDisplayList());
      }
    }
    expect(route === "command" ? await readFuseFile(fs, "/in.pdf") : files.get("in.pdf")).toEqual(input);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  });
}
