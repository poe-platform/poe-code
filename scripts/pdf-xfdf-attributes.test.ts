import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictGet, dictSet } from "../packages/pdf-ast/src/index.js";
const commandUrl = new URL("../packages/safe-bash-command-pdftk/src/index.ts", import.meta.url);
const { createCommandArguments } = await import(join(dirname(findPackageJSON("safe-bash-contracts", commandUrl)!), "dist/index.js"));
const dependency = findPackageJSON("@poe-code/pdf-ast", commandUrl)!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createPdftkCommand, runPdftkCli, runPdftkCliSync } = await import("../packages/safe-bash-command-pdftk/src/index.js");

it.each(["command", "async", "sync"])("fills equivalent default, prefixed and whitespace XFDF values and appearances (%s)", async route => {
  const doc = PdfDocument.create(), page = doc.addPage([400, 800]);
  const fields = ["answer", "control"].map((name, i) => doc.cos.allocateObject(cosDict({
    FT: cosName("Tx"), T: cosString(name), V: cosString("OLD"),
    Subtype: cosName("Widget"), Rect: cosArray([10, i * 24, 390, i * 24 + 20].map(v => cosNumber(v))),
  })));
  dictSet(page.pageDict, "Annots", cosArray(fields));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({Fields: cosArray(fields), DA: cosString("/Helv 10 Tf")}));
  const input = doc.save();
  const results = [];
  for (const prefix of ["", "ns0:"]) for (const [space, equals] of [[" ", "="], [" ", " = "], ["\n", "="]]) {
    const xml = `<?xml version="1.0"?><${prefix}xfdf xmlns${prefix ? ':ns0' : ''}="http://ns.adobe.com/xfdf/"><${prefix}fields><${prefix}field${space}name${equals}"answer"><${prefix}value>NEW</${prefix}value></${prefix}field></${prefix}fields></${prefix}xfdf>`;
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
    expect(filled.getFormFields().map(field => field.value)).toEqual(["NEW", "OLD"]);
    const appearances = filled.cos.resolveArray(dictGet(filled.getPage(0).pageDict, "Annots"))!.items.map(ref => {
      const widget = filled.cos.resolveDict(ref)!;
      const normal = filled.cos.resolve(dictGet(filled.cos.resolveDict(dictGet(widget, "AP")) ?? cosDict(), "N"));
      return normal?.kind === "stream" ? normal.rawBytes : undefined;
    });
    expect(appearances[0]?.length).toBeGreaterThan(0);
    results.push({fields: filled.getFormFields(), appearances});
  }
  for (const result of results.slice(1)) expect(result).toEqual(results[0]);
});
