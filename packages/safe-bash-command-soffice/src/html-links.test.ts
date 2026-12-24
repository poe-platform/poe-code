import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { PDFDocument, PDFDict, PDFName, PDFString, PDFHexString } from "pdf-lib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";
import { parseHtmlBlocks } from "./html.js";

const target = "https://example.com/report";
const query = "https://example.com/search?a=1&b=2#results";
const wrapped = "wrapped ".repeat(20) + "label";
const html = `<p>Before <a href="${target}">REPORT</a> after</p>` +
  `<p>Start <a href="${target}">First</a><a href="${query.replaceAll("&", "&amp;")}">Second</a> End</p>` +
  `<p>Prefix <a href="${query.replaceAll("&", "&amp;")}">${wrapped}</a> Suffix</p>`;

for (const route of ["command", "async", "sync"] as const) test(`HTML PDF retains exact link destinations and label hit areas (${route})`, async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Must not fetch links"); });
  const input = new TextEncoder().encode(html), original = input.slice();
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.html", input]]);
  await writeFuseFile(fs, "/input.html", input);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
  let stderr = "";
  const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) :
    await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  assert.deepEqual(await readFuseFile(fs, "/input.html"), original);
  assert.deepEqual(files.get("/input.html"), original);
  const output = route === "command" ? await readFuseFile(fs, "/output/input.pdf") : files.get("/output/input.pdf")!;
  const display = PdfDocument.load(output).getPage(0).evaluateDisplayList();
  const glyphs = display.glyphs.filter(g => g.unicode.trim());
  const runs = [["Before", undefined], ["REPORT", target], ["afterStart", undefined], ["First", target],
    ["Second", query], ["EndPrefix", undefined], [wrapped.split(" ").join(""), query], ["Suffix", undefined]] as const;
  assert.equal(glyphs.map(g => g.unicode).join(""), runs.map(([text]) => text).join(""));
  let offset = 0;
  for (const [text, uri] of runs) {
    for (const glyph of glyphs.slice(offset, offset + text.length)) {
      assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b].map(channel => Math.round(channel * 255)), uri ? [0, 0, 128] : [0, 0, 0]);
      const hits = display.annotations.filter(a => (glyph.bbox[0] + glyph.bbox[2]) / 2 > a.rect[0] &&
        (glyph.bbox[0] + glyph.bbox[2]) / 2 < a.rect[2] && (glyph.bbox[1] + glyph.bbox[3]) / 2 > a.rect[1] &&
        (glyph.bbox[1] + glyph.bbox[3]) / 2 < a.rect[3]);
      assert.deepEqual(hits.map(a => a.uri), uri ? [uri] : [], `hit area for ${text}: ${glyph.unicode}`);
    }
    offset += text.length;
  }
  const independent = await PDFDocument.load(output);
  const annotations = independent.getPage(0).node.Annots()!;
  assert.ok(annotations.size() >= 5, "wrapped label has multiple link rectangles");
  const uris: string[] = [];
  for (let index = 0; index < annotations.size(); index++) {
    const annotation = annotations.lookup(index, PDFDict);
    assert.equal(annotation.lookup(PDFName.of("Subtype"), PDFName).toString(), "/Link");
    const action = annotation.lookup(PDFName.of("A"), PDFDict);
    assert.equal(action.lookup(PDFName.of("S"), PDFName).toString(), "/URI");
    uris.push(action.lookup(PDFName.of("URI"), PDFString, PDFHexString).decodeText());
  }
  assert.deepEqual(uris.slice(0, 3), [target, target, query]);
  assert.ok(uris.slice(3).every(uri => uri === query));
  assert.equal(fetch.mock.callCount(), 0);
});

test("HTML link ranges survive whitespace normalization, nested styles and list prefixes", () => {
  const [block] = parseHtmlBlocks(`<ol><li> Before <a href="${target}">  R&amp;D <span style="color:#f00">Red</span><br> Again </a> After <a name="bookmark">Plain</a></li></ol>`);
  assert.equal(block!.text, "1. Before R&D Red\nAgain After Plain");
  assert.deepEqual(block!.styles!.map(style => [block!.text!.slice(style.start, style.end), style.uri, style.color]),
    [["1. ", undefined, undefined], ["Before ", undefined, undefined], ["R&D ", target, "000080"], ["Red", target, "ff0000"], ["\nAgain ", target, "000080"], ["After Plain", undefined, undefined]]);
});
