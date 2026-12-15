import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, cosStream, dictGet, dictSet, dictDelete} from "@poe-code/pdf-ast";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) for (const mode of ["same-font", "new-font", "font-collision"]) for (const appearance of [false, true]) {
  test(`${runtime} annotation ${appearance ? "appearance preserves Helvetica metrics" : "without appearance preserves its runtime contract"} for ${mode}`, {skip: !WebAssembly.Suspending}, async () => {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    const memory = runtime === "TypeScript" ? createMemoryFuseFileSystem() : undefined;
    const shell = memory ? new Shell({fs: memory}).use(agentCommands()) : new RustWasmBash({cwd: "/", forceNative: true});
    const fs = memory ?? shell.fs;
    try {
      const doc = PdfDocument.create(), page = doc.addPage([300, 200]);
      page.drawText("Base", {x: 20, y: 150, size: 12});
      const fonts = doc.cos.resolveDict(dictGet(page.getResourcesDict(), "Font"));
      const original = doc.cos.resolveDict(dictGet(fonts, "F1"));
      const widths = dictGet(original, "Widths").items.map(n => n.value);
      if (mode === "new-font") dictDelete(page.dict, "Resources");
      if (mode === "font-collision") dictSet(page.getResourcesDict(), "Font", cosDict({F1: doc.cos.allocateObject(cosDict({Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Courier")}))}));
      const annotation = cosDict({Subtype: cosName("Square"),
        Rect: cosArray([20, 40, 220, 90].map(n => cosNumber(n))), F: cosNumber(4), Contents: cosString("Fallback € test")});
      if (appearance) {
        // A real Form appearance owns the original Helvetica resource, even when
        // the page has no fonts or uses F1 for Courier. Euro is WinAnsi octal 200.
        dictSet(annotation, "AP", cosDict({N: doc.cos.allocateObject(cosStream(
          new TextEncoder().encode("BT /F1 12 Tf 0 10 Td (AP CHECK \\200 test) Tj ET"),
          {dict: cosDict({Type: cosName("XObject"), Subtype: cosName("Form"),
            BBox: cosArray([0, 0, 200, 50].map(n => cosNumber(n))),
            Resources: cosDict({Font: cosDict({F1: dictGet(fonts, "F1")})})})}
        ))}));
      }
      dictSet(page.dict, "Annots", cosArray([doc.cos.allocateObject(annotation)]));
      const input = doc.save(); await writeFuseFile(fs, "/in.pdf", input);
      const result = await shell.exec("qpdf /in.pdf /out.pdf --flatten-annotations=all");
      assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stderr, "");
      const out = PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
      const resources = out.cos.resolveDict(dictGet(out.getPage(0).getResourcesDict(), "Font"));
      const annotations = out.cos.resolve(dictGet(out.getPage(0).dict, "Annots"));
      if (runtime === "Rust" && !appearance) {
        // Native QPDF leaves annotations without /AP unrendered and retained.
        assert.equal(annotations.items.length, 1);
        const retained = out.cos.resolveDict(annotations.items[0]);
        assert.equal(dictGet(retained, "Subtype").decoded, "Square");
        assert.deepEqual(dictGet(retained, "Rect").items.map(n => n.value), [20, 40, 220, 90]);
        assert.equal(dictGet(retained, "F").value, 4);
        assert.deepEqual(dictGet(retained, "Contents").bytes, dictGet(annotation, "Contents").bytes);
        assert.equal(dictGet(retained, "AP"), undefined);
        const beforeFonts = doc.cos.resolveDict(dictGet(page.getResourcesDict(), "Font"));
        assert.deepEqual(resources?.entries.map(entry => entry.key.decoded), beforeFonts?.entries.map(entry => entry.key.decoded));
        for (const entry of beforeFonts?.entries ?? []) {
          const before = doc.cos.resolveDict(entry.value);
          const after = out.cos.resolveDict(dictGet(resources, entry.key.decoded));
          assert.equal(dictGet(after, "BaseFont").decoded, dictGet(before, "BaseFont").decoded);
          for (const key of ["FirstChar", "LastChar"]) assert.equal(dictGet(after, key)?.value, dictGet(before, key)?.value);
          assert.deepEqual(dictGet(after, "Widths")?.items.map(n => n.value), dictGet(before, "Widths")?.items.map(n => n.value));
        }
        assert.equal(out.extractText(), doc.extractText());
        assert.equal(out.extractText(), "Base");
      } else {
        assert.equal(annotations?.items.length ?? 0, 0);
        let appearanceFonts = resources;
        if (runtime === "Rust" && appearance) {
          // QPDF paints the retained Form with its own resources; page font
          // names remain independent even when both scopes use F1.
          assert.equal(resources?.entries.length ?? 0, mode === "new-font" ? 0 : 1);
          const xobjects = out.cos.resolveDict(dictGet(out.getPage(0).getResourcesDict(), "XObject"));
          assert.equal(xobjects.entries.length, 1);
          const form = out.cos.resolve(xobjects.entries[0].value);
          assert.equal(form.kind, "stream");
          assert.equal(dictGet(form.dict, "Subtype").decoded, "Form");
          appearanceFonts = out.cos.resolveDict(dictGet(out.cos.resolveDict(dictGet(form.dict, "Resources")), "Font"));
          assert.equal(appearanceFonts.entries.length, 1);
        } else assert.equal(resources.entries.length, mode === "font-collision" ? 2 : 1);
        const name = appearance
          ? appearanceFonts.entries.find(entry => dictGet(out.cos.resolveDict(entry.value), "BaseFont").decoded === "Helvetica").key.decoded
          : mode === "font-collision" ? "F2" : "F1";
        const font = out.cos.resolveDict(dictGet(appearanceFonts, name));
        assert.equal(dictGet(font, "BaseFont").decoded, "Helvetica");
        assert.equal(dictGet(font, "FirstChar")?.value, 32);
        assert.equal(dictGet(font, "LastChar")?.value, 255);
        assert.deepEqual(dictGet(font, "Widths")?.items.map(n => n.value), widths);
        assert.equal(widths[128 - 32], 556);
        if (mode === "font-collision") assert.equal(dictGet(out.cos.resolveDict(dictGet(resources, "F1")), "BaseFont").decoded, "Courier");
        if (appearance) {
          assert.match(out.extractText(), /AP CHECK € test/);
          assert.doesNotMatch(out.extractText(), /Fallback/);
        } else {
          assert.match(out.extractText(), /Fallback € test/);
        }
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.pdf")), Buffer.from(input));
      if (runtime === "Rust") {assert.equal(shell.forceNative, true); assert.equal(shell._companion, null);}
    } finally {await shell.dispose();}
  });
}
