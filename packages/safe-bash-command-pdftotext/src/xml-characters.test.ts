import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { SaxesParser } from "saxes";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

async function outputs(input: Uint8Array) {
  const args = ["-xml", "-hidden", "/input.pdf", "/out.xml"];
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
  const carrier = createCommandArguments(args);
  const result = await createPdftohtmlCommand().execute({
    command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
    stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  const xml = [new TextDecoder().decode(await readFuseFile(fs, "/out.xml"))];
  for (const run of [runPdftohtmlCli, runPdftohtmlCliSync]) {
    const files = new Map([["/input.pdf", input]]);
    const result = await run(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    xml.push(new TextDecoder().decode(files.get("/out.xml")));
  }
  assert.equal(xml[0], xml[1]); assert.equal(xml[1], xml[2]);
  return xml;
}

test("pdftohtml emits parseable XML for opaque fallback glyphs", async () => {
  const input = await readFile(new URL("../../pdf-ast/src/fixtures/pdfjs-font_ascent_descent.pdf", import.meta.url));
  for (const xml of await outputs(input)) {
    const counts = new Map<string, number>();
    const parser = new SaxesParser();
    parser.on("opentag", tag => counts.set(tag.name, (counts.get(tag.name) ?? 0) + 1));
    parser.write(xml).close();
    assert.equal(counts.get("pdf2xml"), 1);
    assert.equal(counts.get("page"), 1);
    assert.equal(counts.get("fontspec"), 2);
    // Positioned output splits inferred gaps while retaining both source fonts.
    assert.equal(counts.get("text"), 5);
    assert.ok(xml.includes("&amp;"));
    assert.ok(xml.includes("&quot;"));
  }
});

for (const longLink of [false, true]) test(`pdftohtml filters XML font, link and outline strings (long link: ${longLink})`, async () => {
  const doc = PdfDocument.create(), page = doc.addPage([200, 200]);
  page.drawText("Visible & text", { x: 10, y: 100, size: 10 });
  const controls = String.fromCodePoint(...Array.from({ length: 32 }, (_, i) => i).filter(i => ![9, 10, 13].includes(i)));
  const forbidden = controls + "\ufffe\uffff";
  const uri = longLink ? "https://example.test/".padEnd(2047, "x") + "😀" : "https://example.test/";
  const valid = 'é中😀 &<>"';
  const escaped = "é中😀 &amp;&lt;&gt;&quot;";
  const fonts = doc.cos.resolveDict(page.getResourcesDict()!.entries.find(entry => entry.key.decoded === "Font")!.value)!;
  const font = doc.cos.resolveDict(fonts.entries[0]!.value)!;
  dictSet(font, "BaseFont", cosName(`Font${controls}&<>"`));
  dictSet(page.dict, "Annots", cosArray([cosDict({ Type: cosName("Annot"), Subtype: cosName("Link"),
    Rect: cosArray([0, 90, 200, 120].map(value => cosNumber(value))),
    A: cosDict({ S: cosName("URI"), URI: cosString(`${uri}${forbidden}${valid}`) }) })]));
  const title = `Outline${forbidden}\t\n\r${valid}`;
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "Outlines", cosDict({ First: cosDict({
    Title: cosString(title), Dest: cosArray([page.ref, cosName("Fit")])
  }) }));
  for (const xml of await outputs(doc.save())) {
    new SaxesParser().write(xml).close();
    assert.ok(xml.includes('family="Font&amp;&lt;&gt;&quot;"'), xml);
    assert.ok(xml.includes(`href="${uri}${escaped}"`), xml);
    assert.ok(xml.includes(`>Outline\t\n\r${escaped}</item>`), xml);
    assert.ok(xml.includes("Visible &amp; text</a></text>"), xml);
  }
});
