import { mkdirFusePath, readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosNumber, decodePdfString, dictGet, dictSet, tokenizeCos, decodeWinAnsiByte } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

for (const backend of ["sync", "async", "retained"]) for (const mode of ["original", "list", "combo"]) {
  it(`${mode === "original" ? "rejects unsupported glyphs in" : "generates list-box rows and selection in"} the LibreOffice ${mode} form (${backend})`, async () => {
    const original = readFileSync(new URL("../../pdf-ast/src/fixtures/qpdf-resource-from-dr.pdf", import.meta.url));
    const doc = PdfDocument.load(original), form = doc.cos.resolveDict(dictGet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm"))!;
    const fields = doc.cos.resolveArray(dictGet(form, "Fields"))!;
    const ref = fields.items.find(item => {
      const name = dictGet(doc.cos.resolveDict(item)!, "T"); return name?.kind === "string" && decodePdfString(name) === "list1";
    })!;
    if (mode !== "original") {
      dictSet(form, "Fields", cosArray([ref])); dictSet(doc.getPage(0).dict, "Annots", cosArray([ref]));
      dictSet(doc.cos.resolveDict(ref)!, "Ff", cosNumber(mode === "combo" ? 1 << 17 : 0));
    }
    const input = mode === "original" ? original : doc.save(), preserved = Uint8Array.from(input);
    const args = ["in.pdf", "out.pdf", "--generate-appearances"];
    let bytes: Uint8Array;
    if (backend === "retained") {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
      const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
      const execution = createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
        signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(chunk) { errors.push(chunk); } } });
      if (mode === "original") {
        assert.equal((await execution).exitCode, 2);
        assert.equal(Buffer.concat(errors).toString(), 'qpdf: in.pdf: Form font cannot encode "π"\n');
        await assert.rejects(statFusePath(fs, "/out.pdf"), { code: "ENOENT" });
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
        return;
      }
      const result = await execution;
      assert.equal(result.exitCode, 0); assert.equal(Buffer.concat(errors).toString(), "");
      bytes = await readFuseFile(fs, "/out.pdf"); assert.equal(Buffer.compare(await readFuseFile(fs, "/in.pdf"), preserved), 0); assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } else {
      const files = new Map([["in.pdf", input]]);
      if (mode === "original") {
        const result = await (backend === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
        assert.equal(result.exitCode, 2);
        assert.equal(result.stderr, 'qpdf: in.pdf: Form font cannot encode "π"\n');
        assert.equal(files.has("out.pdf"), false);
        return;
      }
      const result = await (backend === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
      assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stderr, ""); bytes = files.get("out.pdf")!;
    }
    assert.equal(Buffer.compare(input, preserved), 0);
    const output = PdfDocument.load(bytes), outputForm = output.cos.resolveDict(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "AcroForm"))!;
    const widget = output.cos.resolveArray(dictGet(outputForm, "Fields"))!.items.map(item => output.cos.resolveDict(item)!).find(field => {
      const name = dictGet(field, "T"); return name?.kind === "string" && decodePdfString(name) === "list1";
    })!;
    const value = dictGet(widget, "V"); assert.equal(value?.kind === "string" && decodePdfString(value), "six");
    const choices = output.cos.resolveArray(dictGet(widget, "Opt"))!;
    assert.deepEqual(choices.items.map(item => item.kind === "string" ? decodePdfString(item) : ""), ["1", "2", "3", "4", "five", "six", "seven", "eight", "9", "10÷", "11", "12"]);
    const normal = output.cos.resolve(dictGet(output.cos.resolveDict(dictGet(widget, "AP"))!, "N")); assert.equal(normal?.kind, "stream"); if (normal?.kind !== "stream") return;
    const content = output.cos.decodeStream(normal), tokens = tokenizeCos(content);
    const rows = tokens.filter(token => token.kind === "string" || token.kind === "hex-string").map(token => Array.from(token.bytes, decodeWinAnsiByte).join(""));
    assert.deepEqual(rows, mode === "combo" ? ["six"] : ["five", "six", "seven", "eight", "9", "10÷"]);
    const paint = new TextDecoder().decode(content);
    if (mode !== "combo") {
      assert.ok(paint.includes("re W n")); assert.equal(paint.split("0.75 g").length - 1, 1);
      const resources = output.cos.resolveDict(dictGet(normal.dict, "Resources"))!, fonts = output.cos.resolveDict(dictGet(resources, "Font"))!;
      const font = output.cos.resolveDict(dictGet(fonts, "F1"))!;
      const baseFont = dictGet(font, "BaseFont"); assert.equal(baseFont?.kind === "name" && baseFont.decoded, "DejaVuSans");
    } else assert.ok(!paint.includes("0.75 g"));
  });
}
