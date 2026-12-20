import { expect, it } from "vitest";
import { PDFArray, PDFContext, PDFDict, PDFDocument, PDFName, PDFObjectParser, PDFRawStream, PDFString, decodePDFRawStream } from "pdf-lib";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictSet } from "@poe-code/pdf-ast";
import { createPdftkCommand, runPdftkCliSync } from "./index.js";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";

function form(inherited: boolean) {
  const doc = PdfDocument.create(), page = doc.addPage([200, 100]);
  const appearance = doc.cos.allocateObject(cosStream(new TextEncoder().encode("q 0.8 g 0 0 60 20 re f Q"), {
    dict: cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"), BBox: cosArray([0, 0, 60, 20].map(value => cosNumber(value))) }),
  }));
  const rect = cosArray([10, 10, 70, 30].map(value => cosNumber(value)));
  const reset = cosDict({ Type: cosName("Annot"), Subtype: cosName("Widget"), T: cosString("reset"), Rect: rect,
    AP: cosDict({ N: appearance }), MK: cosDict({ CA: cosString("Reset") }),
    A: cosDict({ S: cosName("ResetForm"), Fields: cosArray([cosString("name"), cosString("agree")]), Flags: cosNumber(0) }) });
  const resetRef = doc.cos.allocateObject(reset);
  let root = resetRef;
  if (inherited) {
    root = doc.cos.allocateObject(cosDict({ T: cosString("group"), FT: cosName("Btn"), Ff: cosNumber(65536), Kids: cosArray([resetRef]) }));
    dictSet(reset, "Parent", root);
  } else { dictSet(reset, "FT", cosName("Btn")); dictSet(reset, "Ff", cosNumber(65536)); }
  const name = doc.cos.allocateObject(cosDict({ FT: cosName("Tx"), T: cosString("name"), V: cosString("Alice"), DV: cosString("Default") }));
  const agree = doc.cos.allocateObject(cosDict({ Type: cosName("Annot"), Subtype: cosName("Widget"), FT: cosName("Btn"), T: cosString("agree"),
    V: cosName("Off"), DV: cosName("Off"), AS: cosName("Off"), Rect: rect, AP: cosDict({ N: cosDict({ Off: appearance, Yes: appearance }) }) }));
  dictSet(page.pageDict, "Annots", cosArray([resetRef, agree]));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([name, agree, root]) }));
  return doc.save();
}

for (const sync of [false, true]) for (const inherited of [false, true]) {
  it(`exports and self-imports a valueless pushbutton (sync=${sync}, inherited=${inherited})`, async () => {
    const source = form(inherited), files = new Map([["input.pdf", source]]);
    async function run(args: string[], files: Map<string, Uint8Array>) {
      if (sync) return runPdftkCliSync(args, files);
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
      try {
        for (const [path, bytes] of files) await writeFuseFile(fs, `/${path}`, bytes);
        const carrier = createCommandArguments(args); let stderr = "";
        const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
        for (const [path, bytes] of files) expect(await readFuseFile(fs, `/${path}`)).toEqual(bytes);
        const output = args[args.indexOf("output") + 1]!;
        files.set(output, await readFuseFile(fs, `/${output}`));
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
        return { exitCode: result.exitCode, stderr };
      } finally { await fs.destroy(); }
    }
    const exported = await run(["input.pdf", "generate_fdf", "output", "data.fdf"], files);
    expect(exported.stderr).toBe(""); expect(exported.exitCode).toBe(0);
    const data = files.get("data.fdf")!;
    const start = data.findIndex((byte, index) => byte === 60 && data[index + 1] === 60);
    const root = PDFObjectParser.forBytes(data.subarray(start), PDFContext.create()).parseObject() as PDFDict;
    const fields = root.lookup(PDFName.of("FDF"), PDFDict).lookup(PDFName.of("Fields"), PDFArray);
    expect(fields.lookup(0, PDFDict).lookup(PDFName.of("V"), PDFString).decodeText()).toBe("Alice");
    expect(fields.lookup(1, PDFDict).lookup(PDFName.of("V"), PDFName).decodeText()).toBe("Off");
    const reset = inherited ? fields.lookup(2, PDFDict).lookup(PDFName.of("Kids"), PDFArray).lookup(0, PDFDict) : fields.lookup(2, PDFDict);
    expect(reset.lookup(PDFName.of("V"), PDFName).decodeText()).toBe("");
    const filled = await run(["input.pdf", "fill_form", "data.fdf", "output", "output.pdf"], files);
    expect(filled.stderr).toBe(""); expect(filled.exitCode).toBe(0);
    const output = await PDFDocument.load(files.get("output.pdf")!);
    const button = output.getForm().getButton(inherited ? "group.reset" : "reset").acroField;
    expect(button.dict.has(PDFName.of("V"))).toBe(false);
    expect(button.dict.has(PDFName.of("AS"))).toBe(false);
    const original = (await PDFDocument.load(source)).getForm().getButton(inherited ? "group.reset" : "reset").acroField;
    expect(button.getFlags()).toBe(65536);
    for (const key of ["Rect", "MK"]) expect(button.dict.lookup(PDFName.of(key))?.toString()).toBe(original.dict.lookup(PDFName.of(key))?.toString());
    expect(button.dict.lookup(PDFName.of("A"), PDFDict).toString()).toBe(original.dict.lookup(PDFName.of("A"), PDFDict).toString());
    const normal = button.dict.lookup(PDFName.of("AP"), PDFDict).lookup(PDFName.of("N")) as PDFRawStream;
    const originalNormal = original.dict.lookup(PDFName.of("AP"), PDFDict).lookup(PDFName.of("N")) as PDFRawStream;
    expect(decodePDFRawStream(normal).decode()).toEqual(decodePDFRawStream(originalNormal).decode());
    expect(output.getForm().getTextField("name").getText()).toBe("Alice");
    expect(output.getForm().getTextField("name").acroField.dict.lookup(PDFName.of("DV"), PDFString).decodeText()).toBe("Default");
    const checkbox = output.getForm().getCheckBox("agree").acroField;
    for (const key of ["V", "DV", "AS"]) expect(checkbox.dict.lookup(PDFName.of(key), PDFName).decodeText()).toBe("Off");
    expect(files.get("input.pdf")).toEqual(source); expect(files.get("data.fdf")).toEqual(data);
  });
}
