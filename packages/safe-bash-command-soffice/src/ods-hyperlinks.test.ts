import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync } from "./index.js";

// LibreOffice/core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573,
// sc/qa/unit/data/ods/sheet_name_with_dots.ods (MPL-2.0).
// The external control changes only the two xlink:href attributes.
const labels = ["#'1.1.1.1'.C1", "#'1.1.1.1'!C2"];
type Node = DefaultTreeAdapterMap["node"];
function elements(node: Node, tag: string): DefaultTreeAdapterMap["element"][] {
  return [...("tagName" in node && node.tagName === tag ? [node] : []), ...("childNodes" in node ? node.childNodes.flatMap(child => elements(child, tag)) : [])];
}
function text(node: Node): string { return "value" in node ? node.value : "childNodes" in node ? node.childNodes.map(text).join("") : ""; }

for (const external of [false, true]) for (const format of ["xlsx", "html", "csv", "pdf"]) for (const route of ["sdk", "command"])
it(`preserves ODS text:a ${external ? "external" : "internal"} links in ${format} (${route})`, async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Must not fetch hyperlink targets"); });
  const source = new Uint8Array(readFileSync(new URL(`./fixtures/hyperlinks${external ? "-external" : ""}.ods`, import.meta.url)));
  const targets = external ? ["https://example.invalid/a?x=1&y=2", "https://example.invalid/b#c"] : labels;
  const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.ods"];
  const files = new Map<string, Uint8Array>([["/input.ods", source]]);
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.ods", source);
  let stderr = "";
  const result = route === "sdk" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  const output = route === "sdk" ? files.get(`/out/input.${format}`)! : await readFuseFile(fs, `/out/input.${format}`);
  assert.deepEqual(route === "sdk" ? files.get("/input.ods") : await readFuseFile(fs, "/input.ods"), source);
  if (format === "xlsx") {
    const entries = readZipArchiveEntries(output);
    const xml = (path: string) => new TextDecoder().decode(entries.get(path)!);
    const sheet = xml("xl/worksheets/sheet1.xml");
    for (const ref of ["A1", "A2"]) assert.ok(sheet.includes(`<hyperlink ref="${ref}"`), sheet);
    if (external) {
      const rels = xml("xl/worksheets/_rels/sheet1.xml.rels");
      assert.ok(rels.includes('Target="https://example.invalid/a?x=1&amp;y=2"'), rels);
      assert.ok(rels.includes('Target="https://example.invalid/b#c"') || rels.includes('Target="https://example.invalid/b"') && sheet.includes('location="c"'), rels);
    } else for (const cell of ["C1", "C2"]) assert.ok(sheet.includes(`location="&apos;1.1.1.1&apos;!${cell}"`) || sheet.includes(`location="'1.1.1.1'!${cell}"`), sheet);
    for (const name of ["Sheet1", "1.1.1.1"]) assert.ok(xml("xl/workbook.xml").includes(`name="${name}"`));
    assert.ok(xml("xl/styles.xml").includes("<u"));
  } else if (format === "html") {
    const html = new TextDecoder().decode(output), dom = parse(html), links = elements(dom, "a");
    assert.deepEqual(links.map(link => link.attrs.find(attr => attr.name === "href")?.value), targets);
    assert.deepEqual(links.map(text), labels);
    assert.deepEqual(elements(dom, "caption").map(text), ["Sheet1", "1.1.1.1"]);
    if (external) assert.ok(html.includes("x=1&amp;y=2"));
  } else if (format === "pdf") {
    const pdf = PdfDocument.load(output);
    for (const label of labels) assert.ok(pdf.extractText().includes(label));
    if (external) {
      const display = pdf.getPage(0).evaluateDisplayList();
      assert.deepEqual(display.annotations.map(link => link.uri), targets);
      for (const annotation of display.annotations) {
        const rect = annotation.rect;
        const first = display.glyphs.find(g => g.unicode === "#" && g.bbox[1] >= rect[1] && g.bbox[3] <= rect[3]);
        assert.ok(first, "link has a visible label");
        const label = display.glyphs.filter(g => g.baselineY === first.baselineY);
        assert.ok(label.every(g => g.bbox[0] >= rect[0] && g.bbox[2] <= rect[2] && g.bbox[1] >= rect[1] && g.bbox[3] <= rect[3]), "link rectangle covers its full label");
        assert.ok(label.every(g => g.color.r === 0 && g.color.g === 0 && g.color.b === 1), "link keeps its blue font");
      }
    }
  } else assert.equal(new TextDecoder().decode(output), labels.join("\n") + "\n");
  const destination = new Uint8Array([1, 2, 3]);
  files.set(`/out/input.${format}`, destination);
  assert.notEqual(runSofficeCliSync(args, files).exitCode, 0);
  assert.equal(files.get(`/out/input.${format}`), destination);
  assert.equal(fetch.mock.callCount(), 0);
});
