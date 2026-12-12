import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, type PdfDisplayList } from "@poe-code/pdf-ast";
import { PDFDocument, PDFDict, PDFName, PDFString, PDFHexString } from "pdf-lib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeFileCli } from "./index.js";

const target = "https://example.com/retained?q=1#target";
const second = "https://example.com/search?a=1&b=2#results";
const png = "iVBORw0KGgoAAAANSUhEUgAAAFAAAAAoCAIAAADmAupWAAAAV0lEQVR4nO3YwQ0AMAjDQNL9d6ZjRDK+BSKLH9npSGn4dWZ7DKYzmM5gOoPpDKYzmM5gOoPpDKbLTOe5tJvK7rkLG0xnMJ3BdAbTGUxnMJ3BdAbTGUz3AQ05BUysAyVDAAAAAElFTkSuQmCC";

for (const route of ["command", "file"] as const) {
  for (const container of ["body", "cell", "multiple", "image"] as const) {
    test(`HTML ${container} links keep exact destinations and glyph hit areas (${route})`, async t => {
      const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Must not fetch links"); });
      let control: PdfDisplayList | undefined;
      for (const linked of [false, true]) {
        const anchor = (uri: string, text: string) => linked ? `<a href="${uri.replaceAll("&", "&amp;")}">${text}</a>` : text;
        const paragraph = `<p style="font-family:Arial;font-size:12pt;margin:0">Before ${anchor(target, "Target")} After</p>`;
        const content = container === "body" ? paragraph : container === "cell" ? `<table><tr><td>${paragraph}</td></tr></table>` :
          container === "multiple" ? `<table><tr><td><p> \tBefore ${anchor(target, "Tar<span>get</span>")} \n Between ${anchor(second, "Second")}${anchor(target, "Third")} After </p></td><td>Plain</td></tr><tr><td>End</td></tr></table>` :
            `<table><tr><td><p>Before ${anchor(target, "Target")}</p><img width="80" height="40" src="data:image/png;base64,${png}"><p>${anchor(second, "Second")} After</p></td><td>Plain</td></tr></table>`;
        const source = new TextEncoder().encode(`<!doctype html><html><head><meta charset="utf-8"></head><body>${content}</body></html>`);
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/input.html", source);
        const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
        const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); }}};
        const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) :
          await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
            signal: new AbortController().signal, stdin: toByteSource(""), ...io});
        assert.equal(result.exitCode, 0);
        assert.deepEqual(await readFuseFile(fs, "/input.html"), source);
        const output = await readFuseFile(fs, "/output/input.pdf");
        const pdf = PdfDocument.load(output);
        assert.equal(pdf.pageCount, 1);
        const display = pdf.getPage(0).evaluateDisplayList();
        if (control) {
          assert.equal(display.glyphs.length, control.glyphs.length);
          for (const [index, glyph] of display.glyphs.entries()) {
            const plain: typeof glyph = control.glyphs[index]!;
            assert.deepEqual([glyph.unicode, glyph.fontName, glyph.fontSize],
              [plain.unicode, plain.fontName, plain.fontSize]);
            assert.ok(glyph.bbox.every((value, axis) => Math.abs(value - plain.bbox[axis]!) < 0.001), "link metadata must not change layout");
          }
          assert.deepEqual(display.images, control.images);
        }
        control = display;
        assert.equal(display.images.length, container === "image" ? 1 : 0);
        const runs: [string, string | undefined][] = [["Before", undefined], ["Target", target]];
        if (container === "multiple") runs.push(["Between", undefined], ["Second", second], ["Third", target], ["AfterPlainEnd", undefined]);
        else if (container === "image") runs.push(["Second", second], ["AfterPlain", undefined]);
        else runs.push(["After", undefined]);
        const glyphs = display.glyphs.filter(glyph => glyph.unicode.trim());
        assert.equal(glyphs.map(glyph => glyph.unicode).join(""), runs.map(([text]) => text).join(""));
        let offset = 0;
        for (const [text, uri] of runs) {
          for (const glyph of glyphs.slice(offset, offset + text.length)) {
            assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b].map(channel => Math.round(channel * 255)), linked && uri ? [0, 0, 128] : [0, 0, 0]);
            const x = (glyph.bbox[0] + glyph.bbox[2]) / 2, y = (glyph.bbox[1] + glyph.bbox[3]) / 2;
            const hits = display.annotations.filter(annotation => x > annotation.rect[0] && x < annotation.rect[2] && y > annotation.rect[1] && y < annotation.rect[3]);
            assert.deepEqual(hits.map(annotation => annotation.uri), linked && uri ? [uri] : [], `hit area for ${text}: ${glyph.unicode}`);
          }
          offset += text.length;
        }
        const independent = await PDFDocument.load(output), annotations = independent.getPage(0).node.Annots();
        const uris: string[] = [];
        for (let index = 0; index < (annotations?.size() ?? 0); index++) {
          const annotation = annotations!.lookup(index, PDFDict);
          assert.equal(annotation.lookup(PDFName.of("Subtype"), PDFName).toString(), "/Link");
          const action = annotation.lookup(PDFName.of("A"), PDFDict);
          assert.equal(action.lookup(PDFName.of("S"), PDFName).toString(), "/URI");
          uris.push(action.lookup(PDFName.of("URI"), PDFString, PDFHexString).decodeText());
        }
        assert.deepEqual(uris, linked ? runs.flatMap(([, uri]) => uri ? [uri] : []) : []);
      }
      assert.equal(fetch.mock.callCount(), 0);
    });
  }
}
