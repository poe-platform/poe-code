import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, decodePdfString, dictGet, dictSet } from "../packages/pdf-ast/src/index.js";
import { STANDARD_FONT_CFF_BASE64 } from "../packages/pdf-ast/src/fonts/standard-font-data.js";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
const commandUrl = new URL("../packages/safe-bash-command-pdftk/src/index.ts", import.meta.url);
vi.doMock(join(dirname(findPackageJSON("@poe-code/pdf-ast", commandUrl)!), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createCommandArguments } = await import(join(dirname(findPackageJSON("safe-bash-contracts", commandUrl)!), "dist/index.js"));
const { createPdftkCommand, runPdftkCliSync } = await import("../packages/safe-bash-command-pdftk/src/index.js");

// These fonts actually contain the requested glyphs. Helvetica's inability to
// represent Greek is a separate, intentional error (covered in form-encoding).
for (const route of ["command", "sync"] as const) {
  it.each([["Type0", false], ["Type3", false], ["implicit Type1C", false], ["Type0", true]] as const)(`fills representable text with %s (list=%s, ${route})`, async (kind, list) => {
    let doc = PdfDocument.create();
    let page = doc.addPage([320, 100]);
    const value = kind === "Type0" ? "Καλημέρα / Привет / Renée" : kind === "Type3" ? "ΑΒ" : "AB";
    let font;
    if (kind === "Type0") {
      page.drawText(value, { font: doc.embedFont(readFileSync(new URL("../packages/pdf-ast-rust/src/fonts/LiberationSans-Regular.ttf", import.meta.url))), size: 12, x: 10, y: 20 });
      doc = PdfDocument.load(doc.save()); page = doc.getPage(0);
      font = doc.cos.resolveDict(dictGet(page.pageDict, "Resources"))!;
      font = doc.cos.resolveDict(dictGet(font, "Font"))!.entries[0]!.value;
      page.setRawContentStream("");
    } else if (kind === "Type3") {
      const glyph = doc.cos.allocateObject(cosStream(new TextEncoder().encode("600 0 0 0 500 700 d1 0 0 500 700 re f")));
      font = doc.cos.allocateObject(cosDict({ Type: cosName("Font"), Subtype: cosName("Type3"),
        FontMatrix: cosArray([0.001, 0, 0, 0.001, 0, 0].map(n => cosNumber(n))), FontBBox: cosArray([0, 0, 500, 700].map(n => cosNumber(n))),
        Encoding: cosDict({ Differences: cosArray([cosNumber(40), cosName("uni0391"), cosName("uni0392")]) }),
        FirstChar: cosNumber(40), LastChar: cosNumber(41), Widths: cosArray([cosNumber(600), cosNumber(600)]),
        CharProcs: cosDict({ uni0391: glyph, uni0392: glyph }), Resources: cosDict({}) }));
    } else {
      const program = doc.cos.allocateObject(cosStream(Uint8Array.from(atob(STANDARD_FONT_CFF_BASE64["Times-Italic"]), ch => ch.charCodeAt(0)), { dict: cosDict({ Subtype: cosName("Type1C") }) }));
      font = doc.cos.allocateObject(cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("EmbeddedItalic"),
        FirstChar: cosNumber(65), LastChar: cosNumber(66), Widths: cosArray([cosNumber(611), cosNumber(611)]),
        FontDescriptor: cosDict({ Type: cosName("FontDescriptor"), FontFile3: program }) }));
    }
    const field = doc.cos.allocateObject(cosDict({ FT: cosName(list ? "Ch" : "Tx"), ...(list ? { Opt: cosArray([cosString(value)]) } : {}), T: cosString("name"), Subtype: cosName("Widget"), Rect: cosArray([10, 10, 310, 50].map(n => cosNumber(n))) }));
    dictSet(page.pageDict, "Annots", cosArray([field]));
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([field]), DA: cosString("/Custom 12 Tf"), DR: cosDict({ Font: cosDict({ Custom: font }) }) }));
    const input = doc.save(), data = new TextEncoder().encode(`<xfdf><fields><field name="name"><value>${value}</value></field></fields></xfdf>`);
    const sentinel = new TextEncoder().encode("DESTINATION INTACT");
    const files = new Map([["in.pdf", input], ["data.xfdf", data], ["out.pdf", sentinel]]);
    const args = ["in.pdf", "fill_form", "data.xfdf", "output", "out.pdf"];
    let output: Uint8Array;
    if (route === "sync") {
      expect(runPdftkCliSync(args, files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      output = files.get("out.pdf")!;
      expect(files.get("in.pdf")).toEqual(input); expect(files.get("data.xfdf")).toEqual(data);
    } else {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
      for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
      const carrier = createCommandArguments(args); let stdout = "", stderr = "";
      try {
        const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier,
          cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
        expect(result.exitCode, stderr).toBe(0); expect(stdout).toBe(""); expect(stderr).toBe("");
        output = await readFuseFile(fs, "/out.pdf");
        expect(await readFuseFile(fs, "/in.pdf")).toEqual(input); expect(await readFuseFile(fs, "/data.xfdf")).toEqual(data);
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      } finally { await fs.destroy(); }
    }
    const filled = PdfDocument.load(output);
    const widget = filled.cos.resolveDict(filled.cos.resolveArray(dictGet(filled.getPage(0).pageDict, "Annots"))!.items[0])!;
    const stored = dictGet(widget, "V"); expect(stored?.kind).toBe("string");
    if (stored?.kind === "string") expect(decodePdfString(stored)).toBe(value);
    expect(filled.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join("")).toBe(value);
    const ap = filled.cos.resolve(dictGet(filled.cos.resolveDict(dictGet(widget, "AP"))!, "N"));
    expect(ap?.kind).toBe("stream");
    if (ap?.kind === "stream") {
      const resources = filled.cos.resolveDict(dictGet(ap.dict, "Resources"))!;
      const fonts = filled.cos.resolveDict(dictGet(resources, "Font"))!;
      const appearanceFont = filled.cos.resolveDict(dictGet(fonts, "F1"))!;
      expect(dictGet(appearanceFont, "Subtype")).toMatchObject({ kind: "name", decoded: kind === "implicit Type1C" ? "Type1" : kind });
      if (kind === "Type3") expect(Buffer.from(filled.cos.decodeStream(ap)).toString()).toContain(String.raw`(\(\)) Tj`);
    }
  });
}
