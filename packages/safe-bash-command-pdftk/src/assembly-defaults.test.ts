import { expect, it, vi } from "vitest";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli, runPdftkCliSync } from "./index.js";

// Exercise assembly against the current PDF library, independently of its published pin.
vi.mock("@poe-code/pdf-ast", () => vi.importActual("../../pdf-ast/src/index.js"));

function input(name: string, font: string, key: string, explicit: boolean, shared: boolean) {
  const doc = PdfDocument.create();
  const resource = doc.cos.allocateObject(cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName(font) }));
  const da = cosString(`/${key} ${name === "A" ? 12 : 17} Tf ${name === "A" ? "0 g" : "0.2 0.3 0.4 rg"}`);
  const field = cosDict({ FT: cosName("Tx"), T: cosString(name), Kids: cosArray([]), ...(explicit ? { DA: da } : {}) });
  const root = doc.cos.allocateObject(field);
  for (let i = 0; i < (shared ? 2 : 1); i++) {
    const page = doc.addPage([240, 120]);
    const widget = doc.cos.allocateObject(cosDict({ Type: cosName("Annot"), Subtype: cosName("Widget"), Parent: root, P: page.ref, Rect: cosArray([10, 30, 230, 80].map(v => cosNumber(v))) }));
    doc.cos.resolveArray(dictGet(field, "Kids"))!.items.push(widget);
    dictSet(page.pageDict, "Annots", cosArray([widget]));
    // Page resources must stay independent of the form's colliding names.
    dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({ F1: resource }) }));
  }
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([root]), DA: da, DR: doc.cos.allocateObject(cosDict({ Font: doc.cos.allocateObject(cosDict({ [key]: resource })) })) }));
  return doc.save();
}

function appearances(bytes: Uint8Array) {
  const doc = PdfDocument.load(bytes);
  return doc.getPages().map(page => {
    const widget = doc.cos.resolveDict(doc.cos.resolveArray(dictGet(page.pageDict, "Annots"))!.items[0])!;
    const ap = doc.cos.resolveDict(dictGet(widget, "AP"))!;
    const stream = doc.cos.resolve(dictGet(ap, "N"))!;
    if (stream.kind !== "stream") throw new Error("missing appearance");
    const fonts = doc.cos.resolveDict(dictGet(doc.cos.resolveDict(dictGet(stream.dict, "Resources"))!, "Font"))!;
    const font = dictGet(doc.cos.resolveDict(dictGet(fonts, "F1"))!, "BaseFont");
    return { font: font?.kind === "name" ? font.decoded : undefined, content: new TextDecoder().decode(doc.cos.decodeStream(stream)) };
  });
}

for (const backend of ["sync", "async", "command"]) for (const key of ["F1", "F2"]) for (const shared of [false, true]) {
  it(`preserves assembled form defaults (${backend}, ${key}, shared=${shared})`, async () => {
    const a = input("A", "Helvetica", "F1", false, shared), b = input("B", "Courier", key, key === "F2", shared);
    const files = new Map([["a.pdf", a], ["b.pdf", b], ["answers.xfdf", new TextEncoder().encode('<xfdf><fields><field name="A"><value>Hello</value></field><field name="B"><value>Hello</value></field></fields></xfdf>')]]);
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
    async function run(args: string[]) {
      if (backend !== "command") {
        const result = await (backend === "sync" ? runPdftkCliSync : runPdftkCli)(args, files);
        expect(result.exitCode, result.stderr).toBe(0);
      } else {
        const carrier = createCommandArguments(args); let stderr = "";
        const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
        expect(result.exitCode, stderr).toBe(0);
        files.set(args.at(-1)!, await readFuseFile(fs, `/${args.at(-1)!}`));
      }
      return files.get(args.at(-1)!)!;
    }
    const first = await run(["a.pdf", "fill_form", "answers.xfdf", "output", "first.pdf"]);
    const second = await run(["b.pdf", "fill_form", "answers.xfdf", "output", "second.pdf"]);
    const expected = [...appearances(first), ...appearances(second)];
    expect(expected.at(-1)!.font).toBe("Courier");
    expect(expected.at(-1)!.content).toContain("/F1 17 Tf");
    expect(expected.at(-1)!.content).toContain("0.2 0.3 0.4 rg");
    const filledFirst = await run(["first.pdf", "second.pdf", "cat", "output", "filled-first.pdf"]);
    expect(appearances(filledFirst)).toEqual(expected);
    const merged = await run(["a.pdf", "b.pdf", "cat", "output", "merged.pdf"]);
    const assembled = PdfDocument.load(merged), cos = assembled.cos;
    const form = cos.resolveDict(dictGet(cos.resolveDict(cos.rootRef)!, "AcroForm"))!;
    const fonts = cos.resolveDict(dictGet(cos.resolveDict(dictGet(form, "DR"))!, "Font"))!;
    expect(fonts.entries.map(entry => dictGet(cos.resolveDict(entry.value)!, "BaseFont"))).toEqual(expect.arrayContaining([expect.objectContaining({ decoded: "Helvetica" }), expect.objectContaining({ decoded: "Courier" })]));
    const pageFonts = cos.resolveDict(dictGet(cos.resolveDict(dictGet(assembled.getPages().at(-1)!.pageDict, "Resources"))!, "Font"))!;
    expect(dictGet(cos.resolveDict(dictGet(pageFonts, "F1"))!, "BaseFont")).toMatchObject({ decoded: "Courier" });
    const filled = await run(["merged.pdf", "fill_form", "answers.xfdf", "output", "filled.pdf"]);
    expect(PdfDocument.load(filled).getFormFields().map(field => [field.name, field.value])).toEqual([["A", "Hello"], ["B", "Hello"]]);
    expect(appearances(filled)).toEqual(expected);
    expect(files.get("a.pdf")).toEqual(a); expect(files.get("b.pdf")).toEqual(b);
  });
}
