import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

for (const backend of ["sync", "async", "retained"]) {
  for (const indirect of [false, true]) {
    for (const mode of ["all", "print", "screen", "objects", "copy"]) {
      it(`removes flattened form objects and preserves painted values (${backend}, ${mode}, indirect=${indirect})`, async () => {
        const doc = PdfDocument.create(), page = doc.addPage([200, 200]);
        doc.setTitle("Fillable form");
        page.drawText("Name:", { x: 10, y: 150, size: 12 });
        const appearance = doc.cos.allocateObject(cosStream(Buffer.from("BT /F1 12 Tf 0 0 Td (John) Tj ET"), {
          dict: cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"),
            BBox: cosArray([0, 0, 100, 20].map(value => cosNumber(value))), Resources: page.getResourcesDict() })
        }));
        const field = doc.cos.allocateObject(cosDict({ FT: cosName("Tx"), T: cosString("name"), V: cosString("John") }));
        const widget = doc.cos.allocateObject(cosDict({ Subtype: cosName("Widget"), Parent: field, P: page.ref,
          Rect: cosArray([60, 150, 160, 170].map(value => cosNumber(value))), F: cosNumber(4), AP: cosDict({ N: appearance }) }));
        dictSet(doc.cos.resolveDict(field)!, "Kids", cosArray([widget]));
        const form = cosDict({ Fields: cosArray([field]) });
        dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", indirect ? doc.cos.allocateObject(form) : form);
        const link = doc.cos.allocateObject(cosDict({ Subtype: cosName("Link"),
          Rect: cosArray([10, 10, 100, 30].map(value => cosNumber(value))),
          A: cosDict({ S: cosName("URI"), URI: cosString("https://example.com") }) }));
        dictSet(page.dict, "Annots", cosArray([widget, link]));
        const input = doc.save(mode === "objects" ? { objectStreams: "generate" } : {});
        const args = ["in.pdf", ...(mode === "copy" ? [] : [`--flatten-annotations=${mode === "objects" ? "all" : mode}`]), "out.pdf"];
        let output: Uint8Array;
        if (backend === "retained") {
          const fs = createMemoryFuseFileSystem();
          await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
          const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
          const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier,
            cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
            stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes); } } });
          assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
          output = await readFuseFile(fs, "/out.pdf");
          assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
          assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
        } else {
          const files = new Map([["in.pdf", input]]);
          const result = await (backend === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
          assert.equal(result.exitCode, 0, result.stderr);
          output = files.get("out.pdf")!;
          assert.deepEqual(files.get("in.pdf"), input);
        }
        const flattened = PdfDocument.load(output), root = flattened.cos.resolveDict(flattened.cos.rootRef)!;
        assert.equal(flattened.getMetadata().title, "Fillable form");
        assert.equal(dictGet(root, "AcroForm") !== undefined, mode === "copy", "catalog form");
        const widgets = [...flattened.cos.objects.values()].filter(object => {
          const subtype = object.value.kind === "dict" ? dictGet(object.value, "Subtype") : undefined;
          return subtype?.kind === "name" && subtype.decoded === "Widget";
        });
        assert.equal(widgets.length, mode === "copy" ? 1 : 0, "widget objects");
        assert.equal(flattened.cos.objects.has(field.objectNumber), mode === "copy", "field objects");
        const annotations = flattened.cos.resolve(dictGet(flattened.getPage(0).dict, "Annots"));
        assert.equal(annotations?.kind, "array");
        if (annotations?.kind === "array") assert.equal(annotations.items.length, mode === "copy" ? 2 : 1);
        assert.ok(flattened.cos.resolveDict(link), "link preserved");
        if (mode !== "copy") assert.ok(flattened.extractText().includes("John"), "painted field value preserved");
        const json = await runQpdfCli(["--json", "--json-key=acroform", "out.pdf"], new Map([["out.pdf", output]]));
        assert.equal(json.exitCode, 0, json.stderr);
        assert.equal(JSON.parse(json.stdout).acroform.hasacroform, mode === "copy");
      });
    }
  }
}
