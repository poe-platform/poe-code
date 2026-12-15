import { expect, it } from "vitest";
import { PDFArray, PDFContext, PDFDict, PDFDocument, PDFHexString, PDFName, PDFObjectParser, PDFString, PDFTextField, decodePDFRawStream, PDFRawStream } from "pdf-lib";
import { PdfDocument, PdfMemoryBudget, cosArray, cosDict, cosName, cosString, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli } from "./index.js";

// pdf-lib parses the exported COS strings independently of our PDF/FDF reader.
function exportedFields(bytes: Uint8Array): PDFArray {
  const start = bytes.findIndex((byte, index) => byte === 60 && bytes[index + 1] === 60);
  const root = PDFObjectParser.forBytes(bytes.subarray(start), PDFContext.create()).parseObject() as PDFDict;
  return root.lookup(PDFName.of("FDF"), PDFDict).lookup(PDFName.of("Fields"), PDFArray);
}
function text(field: PDFDict, key: string): string {
  const value = field.lookup(PDFName.of(key));
  expect(value instanceof PDFString || value instanceof PDFHexString).toBe(true);
  return (value as PDFString | PDFHexString).decodeText();
}

for (const route of ["buffered", "retained"]) {
  async function run(args: string[], files: Map<string, Uint8Array>) {
    const memoryBudget = new PdfMemoryBudget(64 * 1024 * 1024);
    if (route === "buffered") {
      const result = await runPdftkCli(args, files, undefined, { memoryBudget });
      expect(result.stderr).toBe(""); expect(result.exitCode).toBe(0);
      expect(memoryBudget.liveBytes).toBe(0);
      return;
    }
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    for (const [path, bytes] of files) await writeFuseFile(fs, `/${path}`, bytes);
    const carrier = createCommandArguments(args); let errors = "";
    const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs, memoryBudget,
      signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } } });
    expect(errors).toBe(""); expect(result.exitCode).toBe(0);
    expect(memoryBudget.liveBytes).toBe(0);
    for (const [path, bytes] of files) expect(await readFuseFile(fs, `/${path}`)).toEqual(bytes);
    files.set(args[args.indexOf("output") + 1]!, await readFuseFile(fs, `/${args[args.indexOf("output") + 1]}`));
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    await fs.destroy();
  }

  it.each([
    ["sample", "café € & note"],
    ["café", "NEW"],
    ["東京", "NEW"],
  ])(`${route} exports Unicode names and values and updates the existing widget: %s`, async (name, value) => {
    const source = await PDFDocument.create(), page = source.addPage([260, 180]);
    const field = source.getForm().createTextField(name); field.setText(value); field.addToPage(page, { x: 20, y: 60, width: 220, height: 40 });
    const input = await source.save({ useObjectStreams: false }); field.setText("OLD");
    const files = new Map([["source.pdf", input], ["target.pdf", await source.save({ useObjectStreams: false })]]);
    await run(["source.pdf", "generate_fdf", "output", "data.fdf"], files);
    const fields = exportedFields(files.get("data.fdf")!); expect(fields.size()).toBe(1);
    const exported = fields.lookup(0, PDFDict); expect(text(exported, "T")).toBe(name); expect(text(exported, "V")).toBe(value);
    await run(["target.pdf", "fill_form", "data.fdf", "output", "filled.pdf"], files);
    const filled = await PDFDocument.load(files.get("filled.pdf")!);
    const actual = filled.getForm().getFields(); expect(actual.map(item => item.getName())).toEqual([name]);
    expect((actual[0] as PDFTextField).getText()).toBe(value);
    expect(actual[0]!.acroField.getWidgets()).toHaveLength(1);
    if (value === "NEW") {
      const appearance = actual[0]!.acroField.getWidgets()[0]!.getAppearances()!.normal as PDFRawStream;
      const commands = new TextDecoder().decode(decodePDFRawStream(appearance).decode());
      expect(commands).toContain("(NEW)"); expect(commands).not.toContain("(OLD)");
    }
  });

  it(`${route} preserves Unicode arrays, hierarchy, CR/LF and non-BMP values without requiring appearance glyphs`, async () => {
    const doc = PdfDocument.create(); doc.addPage();
    const values = ["東京😀 (x)\\\r\n\u0018", "café €"];
    const child = cosDict({ T: cosString("子"), FT: cosName("Ch"), V: cosArray(values.map(value => cosString(value))) });
    const parent = cosDict({ T: cosString("café"), Kids: cosArray([child]) });
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([parent]) }));
    const files = new Map([["source.pdf", doc.save()]]);
    await run(["source.pdf", "generate_fdf", "output", "data.fdf"], files);
    const exported = exportedFields(files.get("data.fdf")!).lookup(0, PDFDict);
    expect(text(exported, "T")).toBe("café");
    const leaf = exported.lookup(PDFName.of("Kids"), PDFArray).lookup(0, PDFDict); expect(text(leaf, "T")).toBe("子");
    const array = leaf.lookup(PDFName.of("V"), PDFArray);
    expect(Array.from({ length: array.size() }, (_, index) => (array.lookup(index) as PDFHexString | PDFString).decodeText())).toEqual(values);
  });
}
