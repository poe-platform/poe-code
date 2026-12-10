import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli, runPdftkCliSync } from "./index.js";

it.each(["command", "async", "sync"])("fills equivalent default and prefixed XFDF values and appearances (%s)", async route => {
  const doc = PdfDocument.create(), page = doc.addPage([400, 800]);
  const fields = Array.from({length: 32}, (_, i) => doc.cos.allocateObject(cosDict({
    FT: cosName("Tx"), T: cosString(`field${i}`), V: cosString(i < 16 ? `existing${i}` : ""),
    Subtype: cosName("Widget"), Rect: cosArray([10, i * 24, 390, i * 24 + 20].map(v => cosNumber(v))),
  })));
  dictSet(page.pageDict, "Annots", cosArray(fields));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({Fields: cosArray(fields), DA: cosString("/Helv 10 Tf")}));
  const input = doc.save();
  const results = [];
  for (const prefix of ["", "ns0:"]) {
    const xml = `<?xml version="1.0"?><${prefix}xfdf xmlns${prefix ? ':ns0' : ''}="http://ns.adobe.com/xfdf/"><${prefix}fields>${Array.from({length: 16}, (_, i) => `<${prefix}field name="field${i + 16}"><${prefix}value>new &amp; ${i}</${prefix}value></${prefix}field>`).join("")}</${prefix}fields></${prefix}xfdf>`;
    const data = new TextEncoder().encode(xml), files = new Map([["in.pdf", input], ["data.xfdf", data]]);
    const args = ["in.pdf", "fill_form", "data.xfdf", "output", "out.pdf"];
    let output: Uint8Array;
    if (route === "command") {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
      for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
      const carrier = createCommandArguments(args);
      const result = await createPdftkCommand().execute({command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: {TMPDIR: "/scratch"}, fs:fs,
        signal: new AbortController().signal, stdin: (async function* () {})(), stdout: {async write() {}}, stderr: {async write() {}}});
      expect(result.exitCode).toBe(0);
      output = await readFuseFile(fs, "/out.pdf");
      expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
      expect(await readFuseFile(fs, "/data.xfdf")).toEqual(data);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    } else {
      const result = await (route === "sync" ? runPdftkCliSync : runPdftkCli)(args, files);
      expect(result.exitCode, result.stderr).toBe(0);
      output = files.get("out.pdf")!;
      expect(files.get("in.pdf")).toEqual(input);
      expect(files.get("data.xfdf")).toEqual(data);
    }
    const filled = PdfDocument.load(output);
    expect(filled.getFormFields().map(field => field.value)).toEqual(Array.from({length: 32}, (_, i) => i < 16 ? `existing${i}` : `new & ${i - 16}`));
    const appearances = filled.cos.resolveArray(dictGet(filled.getPage(0).pageDict, "Annots"))!.items.map(ref => {
      const widget = filled.cos.resolveDict(ref)!;
      const normal = filled.cos.resolve(dictGet(filled.cos.resolveDict(dictGet(widget, "AP")) ?? cosDict(), "N"));
      return normal?.kind === "stream" ? normal.rawBytes : undefined;
    });
    expect(appearances.slice(16).every(bytes => bytes && bytes.length > 0)).toBe(true);
    results.push({fields: filled.getFormFields(), appearances});
  }
  expect(results[1]).toEqual(results[0]);
});
