import { expect, it } from "vitest";
import { PDFArray, PDFContext, PDFDict, PDFDocument, PDFName, PDFObjectParser, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { PdfDocument, PdfMemoryBudget, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli } from "./index.js";

function form(state: string, selected: boolean) {
  const doc = PdfDocument.create(), page = doc.addPage([100, 60]);
  const appearances = ["0 1 0", "1 0 0"].map(color => doc.cos.allocateObject(cosStream(
    new TextEncoder().encode(`${color} rg 0 0 20 20 re f`),
    { dict: cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"), BBox: cosArray([0, 0, 20, 20].map(value => cosNumber(value))) }) },
  )));
  const field = doc.cos.allocateObject(cosDict({ Type: cosName("Annot"), Subtype: cosName("Widget"), FT: cosName("Btn"), T: cosString("check"),
    V: cosName(selected ? state : "Off"), AS: cosName(selected ? state : "Off"), Rect: cosArray([10, 20, 30, 40].map(value => cosNumber(value))),
    AP: cosDict({ N: cosDict({ Off: appearances[0]!, [state]: appearances[1]! }) }) }));
  dictSet(page.pageDict, "Annots", cosArray([field]));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([field]) }));
  return doc.save();
}

async function run(retained: boolean, args: string[], files: Map<string, Uint8Array>) {
  const memoryBudget = new PdfMemoryBudget(64 * 1024 * 1024);
  if (!retained) {
    const result = await runPdftkCli(args, files, undefined, { memoryBudget });
    expect(result.stderr).toBe(""); expect(result.exitCode).toBe(0);
  } else {
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    try {
      for (const [path, bytes] of files) await writeFuseFile(fs, `/${path}`, bytes);
      const carrier = createCommandArguments(args); let errors = "";
      const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs, memoryBudget,
        signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } } });
      expect(errors).toBe(""); expect(result.exitCode).toBe(0);
      for (const [path, bytes] of files) expect(await readFuseFile(fs, `/${path}`)).toEqual(bytes);
      const output = args[args.indexOf("output") + 1]!;
      files.set(output, await readFuseFile(fs, `/${output}`));
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    } finally { await fs.destroy(); }
  }
  expect(memoryBudget.liveBytes).toBe(0);
}

for (const retained of [false, true]) {
  it.each([
    ["A#42", "/A#2342"], ["Go Ahead", "/Go#20Ahead"], ["A/B", "/A#2FB"],
    ["()<>[]{}/%#", "/#28#29#3C#3E#5B#5D#7B#7D#2F#25#23"], ["A\t\n\r\f B", "/A#09#0A#0D#0C#20B"],
    ["Plain", "/Plain"], ["0", "/0"], ["false", "/false"], ["Off", "/Off"],
  ])(`exports checkbox PDF names and preserves selected appearances (retained=${retained}): %s`, async (state, token) => {
    const selected = state !== "Off", on = selected ? state : "Plain";
    const source = form(on, selected), target = form(on, !selected);
    const files = new Map([["source.pdf", source], ["target.pdf", target]]);
    await run(retained, ["source.pdf", "generate_fdf", "output", "data.fdf"], files);
    const data = files.get("data.fdf")!;
    expect(new TextDecoder().decode(data)).toContain(`/V ${token} `);
    // Independent parser: a literal # must not be interpreted as another hex escape.
    const start = data.findIndex((byte, index) => byte === 60 && data[index + 1] === 60);
    const root = PDFObjectParser.forBytes(data.subarray(start), PDFContext.create()).parseObject() as PDFDict;
    const fields = root.lookup(PDFName.of("FDF"), PDFDict).lookup(PDFName.of("Fields"), PDFArray);
    expect(fields.lookup(0, PDFDict).lookup(PDFName.of("V"), PDFName).decodeText()).toBe(state);
    for (const importer of [false, true]) {
      const transferred = new Map(files);
      await run(importer, ["target.pdf", "fill_form", "data.fdf", "output", "filled.pdf"], transferred);
      const output = transferred.get("filled.pdf")!;
      const independent = await PDFDocument.load(output);
      const field = independent.getForm().getCheckBox("check").acroField;
      expect(field.dict.lookup(PDFName.of("V"), PDFName).decodeText()).toBe(state);
      const widget = field.getWidgets()[0]!;
      expect(widget.getAppearanceState()!.decodeText()).toBe(state);
      const appearances = widget.getAppearances()!.normal as PDFDict;
      const appearance = appearances.lookup(widget.getAppearanceState()!) as PDFRawStream;
      expect(appearance).toBeInstanceOf(PDFRawStream);
      expect(new TextDecoder().decode(decodePDFRawStream(appearance).decode())).toBe(`${selected ? "1 0 0" : "0 1 0"} rg 0 0 20 20 re f`);
      expect(PdfDocument.load(output).getPage(0).renderToBitmap({ scale: 1 }).data).toEqual(PdfDocument.load(source).getPage(0).renderToBitmap({ scale: 1 }).data);
      expect(transferred.get("source.pdf")).toEqual(source); expect(transferred.get("target.pdf")).toEqual(target);
    }
  });
}
