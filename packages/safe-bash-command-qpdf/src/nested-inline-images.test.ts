import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { PdfDocument, dictGet, dictSet, cosStream, parseContentStream, type PdfContentNode } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";
import fixture from "./nested-inline-images.fixture.json" with { type: "json" };

function inlineCount(nodes: readonly PdfContentNode[]): number {
  return nodes.reduce((count, node) => count + (node.kind === "inline-image" ? 1 : node.kind === "graphics-group" ? inlineCount(node.ops) : node.kind === "marked-content" ? inlineCount(node.children) : 0), 0);
}

for (const layout of ["nested", "direct", "shared", "cycle", "collision", "uncompress"]) {
  for (const minimum of [undefined, 0]) {
    it(`externalizes Form inline images (${layout}, minimum ${minimum ?? "default"}) across all APIs`, async () => {
      const original = Buffer.from(fixture.base64, "base64");
      assert.equal(createHash("sha256").update(original).digest("hex"), fixture.sha256);
      const doc = PdfDocument.load(original), page = doc.getPage(0);
      const outer = doc.cos.resolve(dictGet(doc.cos.resolveDict(dictGet(page.getResourcesDict(), "XObject"))!, "Fx1"));
      assert.ok(outer?.kind === "stream");
      const outerResources = doc.cos.resolveDict(dictGet(outer.dict, "Resources"))!;
      const innerRef = dictGet(doc.cos.resolveDict(dictGet(outerResources, "XObject"))!, "Fx1")!;
      const inner = doc.cos.resolve(innerRef);
      assert.ok(inner?.kind === "stream");
      if (layout === "direct") {
        page.setRawContentStream(doc.cos.decodeStream(inner));
        dictSet(page.dict, "Resources", dictGet(inner.dict, "Resources")!);
        doc.cos.requiresFullRewrite = true;
      } else if (layout === "shared") {
        const other = doc.addPage();
        other.setRawContentStream(page.getRawContentStream());
        dictSet(other.dict, "Resources", page.getResourcesDict());
      } else if (layout === "cycle") {
        const resources = doc.cos.resolveDict(dictGet(inner.dict, "Resources"))!;
        dictSet(doc.cos.resolveDict(dictGet(resources, "XObject"))!, "Cycle", innerRef);
        Object.assign(inner, cosStream(Buffer.concat([doc.cos.decodeStream(inner), Buffer.from("\n/Cycle Do")]), { dict: inner.dict }));
      }
      if (layout === "collision") {
        for (const resources of [page.getResourcesDict(), outerResources, doc.cos.resolveDict(dictGet(inner.dict, "Resources"))!]) {
          const xobjects = doc.cos.resolveDict(dictGet(resources, "XObject"))!;
          for (let i = 1; i <= 6; i++) dictSet(xobjects, `ImExt${i}`, innerRef);
        }
      }
      const input = layout === "nested" ? original : doc.save();
      const args = ["in.pdf", "--externalize-inline-images", ...(layout === "uncompress" ? ["--stream-data=uncompress"] : []), ...(minimum === undefined ? [] : ["--ii-min-bytes=0"]), "out.pdf"];
      const outputs: Uint8Array[] = [];
      for (const route of ["async", "sync", "command"]) {
        let bytes: Uint8Array;
        if (route === "command") {
          const fs = createMemoryFuseFileSystem();
          await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
          const guarded = new Proxy(fs, { get(owner, key) {
            if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file Form image I/O"); };
            const value = Reflect.get(owner, key); return typeof value === "function" ? value.bind(owner) : value;
          } });
          const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
          const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded,
            signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(chunk) { errors.push(chunk); } } });
          assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
          bytes = await readFuseFile(fs, "/out.pdf");
          assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
        } else {
          const files = new Map<string, Uint8Array>([["in.pdf", input]]);
          const result = await (route === "async" ? runQpdfCli : runQpdfCliSync)(args, files);
          assert.equal(result.exitCode, 0, result.stderr); bytes = files.get("out.pdf")!;
        }
        outputs.push(bytes);
        const output = PdfDocument.load(bytes);
        let inline = inlineCount(output.getPage(0).getContentAst()), images = 0, forms = 0;
        for (const object of output.cos.objects.values()) {
          if (object.value.kind !== "stream") continue;
          const subtype = dictGet(object.value.dict, "Subtype");
          if (subtype?.kind === "name" && subtype.decoded === "Image") images++;
          if (subtype?.kind === "name" && subtype.decoded === "Form") {
            forms++;
            inline += inlineCount(parseContentStream(output.cos.decodeStream(object.value)));
          }
        }
        assert.equal(inline, minimum === 0 ? 0 : layout === "direct" ? 2 : 3, route);
        assert.equal(images, layout === "direct" ? minimum === 0 ? 2 : 0 : minimum === 0 ? 6 : 3, route);
        assert.equal(forms, layout === "direct" ? 0 : 2, "Form identities must be reused");
        if (layout === "collision") {
          for (const object of output.cos.objects.values()) {
            const dict = object.value.kind === "stream" ? object.value.dict : object.value.kind === "dict" ? object.value : undefined;
            const resources = dict && output.cos.resolveDict(dictGet(dict, "Resources"));
            const xobjects = resources && output.cos.resolveDict(dictGet(resources, "XObject"));
            if (!xobjects) continue;
            for (let i = 1; i <= 6; i++) {
              const existing = output.cos.resolve(dictGet(xobjects, `ImExt${i}`));
              assert.ok(existing?.kind === "stream");
              const subtype = dictGet(existing.dict, "Subtype");
              assert.ok(subtype?.kind === "name" && subtype.decoded === "Form");
            }
          }
        }
        if (layout !== "cycle") {
          const before = PdfDocument.load(input);
          assert.equal(output.extractText(), before.extractText());
          for (let page = 0; page < output.getPages().length; page++) assert.deepEqual(output.renderPageToPng(page, { scale: 0.25 }), before.renderPageToPng(page, { scale: 0.25 }));
        }
      }
      assert.deepEqual(outputs[1], outputs[0]); assert.deepEqual(outputs[2], outputs[0]);
    });
  }
}
