import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosBool, cosDict, cosName, cosNumber, cosString, decodePdfString, dictGet, dictSet, setDocumentFormField } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

for (const backend of ["sync", "async", "retained"]) {
  async function run(input: Uint8Array, options: string[]) {
    const args = ["in.pdf", ...options, "out.pdf"];
    if (backend !== "retained") {
      const files = new Map([["in.pdf", input]]);
      const result = await (backend === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
      return { ...result, output: files.get("out.pdf")! };
    }
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/in.pdf", input);
    const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
    const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier,
      cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes); } } });
    return { ...result, stderr: Buffer.concat(errors).toString(), output: await readFuseFile(fs, "/out.pdf") };
  }
  for (const combo of [false, true]) {
    for (const fill of [false, true]) {
      it(`${backend}: ${combo ? "combo" : "list"} appearances preserve options and selection (fill: ${fill})`, async () => {
        const doc = PdfDocument.create(), page = doc.addPage([200, 180]);
        const labels = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
        const font = doc.cos.allocateObject(cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Courier") }));
        const widget = doc.cos.allocateObject(cosDict({ Type: cosName("Annot"), Subtype: cosName("Widget"),
          FT: cosName("Ch"), T: cosString("list"), V: cosString("six"), Ff: cosNumber(combo ? 131072 : 0),
          Opt: cosArray(labels.map(label => cosString(label))), I: cosArray([cosNumber(5)]), TI: cosNumber(4),
          Rect: cosArray([10, 50, 110, 126].map(value => cosNumber(value))) }));
        dictSet(page.dict, "Annots", cosArray([widget]));
        dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([widget]),
          DA: cosString("/Custom 10 Tf"), DR: cosDict({ Font: cosDict({ Custom: font }) }), NeedAppearances: cosBool(true) }));
        if (fill) setDocumentFormField(doc.cos, "list", "eight");
        const result = await run(doc.save(), ["--generate-appearances"]);
        assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stderr, "");
        const output = PdfDocument.load(result.output);
        const field = output.cos.resolveDict(output.cos.resolveArray(dictGet(output.getPage(0).dict, "Annots"))!.items[0])!;
        const value = dictGet(field, "V")!;
        assert.equal(value.kind === "string" && decodePdfString(value), fill ? "eight" : "six");
        assert.equal(output.cos.resolveArray(dictGet(field, "Opt"))!.items.length, labels.length);
        const ap = output.cos.resolveDict(dictGet(field, "AP"))!;
        const stream = output.cos.resolve(dictGet(ap, "N"))!;
        assert.equal(stream.kind, "stream"); if (stream.kind !== "stream") return;
        const content = Buffer.from(output.cos.decodeStream(stream)).toString().replace(/<([0-9a-f]+)>/g, (_, hex: string) => `(${Buffer.from(hex, "hex").toString("latin1")})`);
        assert.ok(content.includes(fill ? "(eight) Tj" : "(six) Tj"), content);
        assert.equal(content.includes("(five) Tj"), !combo, content);
        assert.equal(content.includes("0.75 g"), !combo, content);
        if (!combo) {
          assert.ok(content.includes(" re W n"), content);
          assert.ok(content.includes(`q 0.75 g 2 ${fill ? 26 : 50} 96 12 re f Q`), content);
          assert.ok(!content.includes("(one) Tj"), content);
          const resources = output.cos.resolveDict(dictGet(stream.dict, "Resources"))!;
          const fonts = output.cos.resolveDict(dictGet(resources, "Font"))!;
          const actualFont = output.cos.resolveDict(dictGet(fonts, "F1"))!;
          const baseFont = dictGet(actualFont, "BaseFont");
          assert.equal(baseFont?.kind === "name" && baseFont.decoded, "Courier");
        }
      });
    }
  }
}
