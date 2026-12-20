import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosBool, cosDict, cosName, cosNumber, cosStream, cosString, decodePdfString, dictDelete, dictGet, dictSet } from "@poe-code/pdf-ast";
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
  for (const mode of ["all", "print", "screen"]) {
    for (const scenario of ["stale", "generate", "generate-remove", "two-step", "current", "warning-exit-0", "no-warn"]) {
      it(`${backend}: ${mode} flatten handles ${scenario} form appearances`, async () => {
        const doc = PdfDocument.create(), page = doc.addPage([200, 180]);
        page.drawText("Page", { x: 10, y: 150, size: 10 });
        const appearance = doc.cos.allocateObject(cosStream(Buffer.from("q Q"), {
          dict: cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"), BBox: cosArray([0, 0, 100, 20].map(value => cosNumber(value))) })
        }));
        const widget = doc.cos.allocateObject(cosDict({ Type: cosName("Annot"), Subtype: cosName("Widget"),
          FT: cosName("Tx"), T: cosString("text"), V: cosString("abc"), F: cosNumber(4),
          Rect: cosArray([10, 100, 110, 120].map(value => cosNumber(value))), AP: cosDict({ N: appearance }) }));
        const stamp = doc.cos.allocateObject(cosDict({ Type: cosName("Annot"), Subtype: cosName("Stamp"),
          F: cosNumber(4), Rect: cosArray([10, 50, 110, 70].map(value => cosNumber(value))), Contents: cosString("STAMP") }));
        dictSet(page.dict, "Annots", cosArray([widget, stamp]));
        dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([widget]), NeedAppearances: cosBool(scenario !== "current") }));
        let input = doc.save();
        if (scenario === "two-step") {
          const generated = await run(input, ["--generate-appearances"]);
          assert.equal(generated.exitCode, 0, generated.stderr);
          input = generated.output;
        }
        const options = [`--flatten-annotations=${mode}`];
        if (scenario === "generate" || scenario === "generate-remove") options.push("--generate-appearances");
        if (scenario === "generate-remove") options.push("--remove-acroform");
        if (scenario === "warning-exit-0" || scenario === "no-warn") options.push(`--${scenario}`);
        const result = await run(input, options);
        const stale = ["stale", "warning-exit-0", "no-warn"].includes(scenario);
        assert.equal(result.exitCode, stale && scenario !== "warning-exit-0" ? 3 : 0, result.stderr);
        if (stale && scenario !== "no-warn") assert.ok(result.stderr.includes("form fields will not be flattened"), result.stderr);
        else assert.equal(result.stderr, "");
        const output = PdfDocument.load(result.output), catalog = output.cos.resolveDict(output.cos.rootRef)!;
        const form = output.cos.resolveDict(dictGet(catalog, "AcroForm"));
        assert.equal(!!form, stale);
        const annots = output.cos.resolve(dictGet(output.getPages()[0]!.dict, "Annots"));
        if (stale) {
          assert.equal(annots?.kind, "array");
          if (annots?.kind !== "array") assert.fail("missing widgets");
          assert.equal(annots.items.length, 1);
          const value = dictGet(output.cos.resolveDict(annots.items[0])!, "V");
          assert.equal(value?.kind === "string" ? decodePdfString(value) : undefined, "abc");
          const need = dictGet(form!, "NeedAppearances");
          assert.equal(need?.kind === "boolean" && need.value, true);
        } else assert.equal(annots, undefined);
        // Inspect flattened page content without synthesizing the retained live widgets.
        dictDelete(output.getPage(0).dict, "Annots");
        const text = output.extractText();
        assert.ok(text.includes("STAMP"));
        assert.equal(text.includes("abc"), scenario === "generate" || scenario === "generate-remove" || scenario === "two-step", text);
      });
    }
  }
}
