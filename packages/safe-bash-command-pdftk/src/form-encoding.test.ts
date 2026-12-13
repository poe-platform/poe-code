import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, decodePdfString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli, runPdftkCliSync } from "./index.js";

for (const route of ["command", "async", "sync"]) {
  it.each([
    ["Alex Morgan", undefined], ["José Müller", undefined], ["Lucía", undefined],
    ["Zoë", undefined], ["€ ‘(Zoë)\\", undefined],
    ["Zoë Żółć Αθήνα", "Ż"], ["Αθήνα", "Α"], ["漢", "漢"],
    ["André", undefined, "Courier"], ["漢", "漢", "Courier"]
  ] as const)(`encodes field text using the selected font (${route}): %s`, async (value, unsupported, replacementFont?: string) => {
    const doc = PdfDocument.create(), page = doc.addPage([160, 100]);
    const font = doc.cos.allocateObject(cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica"), Encoding: cosName("WinAnsiEncoding") }));
    const field = doc.cos.allocateObject(cosDict({ FT: cosName("Tx"), T: cosString("firstName"), V: cosString("Lucía"), Subtype: cosName("Widget"), Rect: cosArray([10, 10, 150, 40].map(v => cosNumber(v))) }));
    dictSet(page.pageDict, "Annots", cosArray([field]));
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([field]), DA: cosString("/F3 11 Tf"), DR: cosDict({ Font: cosDict({ F3: font }) }) }));
    const input = doc.save(), original = input.slice(), xfdf = new TextEncoder().encode(`<xfdf><fields><field name="firstName"><value>${value}</value></field></fields></xfdf>`);
    const sentinel = new TextEncoder().encode("DESTINATION INTACT");
    const args = ["in.pdf", "fill_form", "data.xfdf", "output", "out.pdf", ...(replacementFont ? ["replacement_font", replacementFont] : [])], files = new Map([["in.pdf", input], ["data.xfdf", xfdf], ["out.pdf", sentinel]]);
    let output: Uint8Array, result;
    if (route === "command") {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch");
      for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
      const carrier = createCommandArguments(args);
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const executed = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
      result = { ...executed, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
      output = await readFuseFile(fs, "/out.pdf");
      expect(await readFuseFile(fs, "/in.pdf")).toEqual(original);
      expect(await readFuseFile(fs, "/data.xfdf")).toEqual(xfdf);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    } else {
      result = await (route === "sync" ? runPdftkCliSync : runPdftkCli)(args, files);
      output = files.get("out.pdf")!;
      expect(files.get("in.pdf")).toEqual(original);
      expect(files.get("data.xfdf")).toEqual(xfdf);
    }
    expect(result.stdout).toBe("");
    if (unsupported) {
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toBe(`Error: Form font cannot encode "${unsupported}"\n`);
      expect(output).toEqual(sentinel);
      return;
    }
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    const filled = PdfDocument.load(output);
    const widget = filled.cos.resolveDict(filled.cos.resolveArray(dictGet(filled.getPage(0).pageDict, "Annots"))!.items[0])!;
    const stored = dictGet(widget, "V"); expect(stored?.kind).toBe("string");
    if (stored?.kind === "string") expect(decodePdfString(stored)).toBe(value);
    const normal = filled.cos.resolve(dictGet(filled.cos.resolveDict(dictGet(widget, "AP"))!, "N"));
    expect(normal?.kind).toBe("stream");
    if (normal?.kind === "stream") {
      const content = Buffer.from(normal.rawBytes).toString("ascii");
      if (value === "Lucía") expect(content).toContain(String.raw`Luc\355a`);
      if (value.includes("Zoë")) expect(content).toContain(String.raw`Zo\353`);
      expect(filled.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join("")).toBe(value);
    }
  });
}
