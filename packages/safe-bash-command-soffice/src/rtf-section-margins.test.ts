import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {odtLength} from "./odt-length.js";
import recorded from "./fixtures/rtf-section-margins.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const sides = ["left", "right", "top", "bottom"] as const;
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
const words = (text: string) => text.trim().split(/\s+/u).join(" ");

async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync", format: string, extension = "rtf") {
  const fs = createMemoryFuseFileSystem(), path = `/input.${extension}`, original = input.slice(), files = new Map([[path, input]]);
  const args = ["--headless", "--convert-to", format, path];
  try {
    await writeFuseFile(fs, path, input);
    const buffered = route === "sync" || route === "async";
    const result = buffered ? await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(buffered ? files.get(path) : await readFuseFile(fs, path), original);
    return buffered ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}

function checkPdf(bytes: Uint8Array, pages: typeof recorded.cases[number]["pages"]) {
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, pages.length);
  for (const [index, expected] of pages.entries()) {
    const page = pdf.getPage(index), glyphs = page.evaluateDisplayList().glyphs;
    assert.deepEqual([page.width, page.height], expected.size);
    assert.equal(words(page.extractText()), words(expected.text));
    assert.equal(new Set(glyphs.map(g => g.matrix[5])).size, expected.lines, "line wrapping");
    // The separate RTF text-origin discrepancy is at most 0.1pt.
    assert.ok(Math.abs(glyphs[0]!.matrix[4] - expected.origin[0]!) <= 0.11, "left margin");
    assert.ok(Math.abs(page.height - glyphs[0]!.matrix[5] - expected.origin[1]!) <= 0.02, "top margin");
  }
}

function checkEditable(bytes: Uint8Array, format: string, expected: typeof recorded.cases[number]["margins"]) {
  const parts = readZipArchiveEntries(bytes);
  const xml = (name: string) => [...elements(parseXml(new TextDecoder().decode(parts.get(name)), {retainContent: true}))];
  let margins: number[][];
  if (format === "docx") {
    margins = xml("word/document.xml").filter(n => n.name === "w:sectPr").map(section => {
      const size = section.children.find(n => n.name === "w:pgSz"), margin = section.children.find(n => n.name === "w:pgMar");
      assert.deepEqual([Number(size && attr(size, "w:w") || 12240), Number(size && attr(size, "w:h") || 15840)], [12240, 15840]);
      assert.equal(size && attr(size, "w:orient") || "portrait", "portrait");
      return sides.map(side => Number(margin && attr(margin, `w:${side}`) || 1440) / 20);
    });
    if (!margins.length) margins = [[72, 72, 72, 72]];
  } else {
    const styles = xml("styles.xml"), content = xml("content.xml");
    const masters = styles.filter(n => n.name === "style:master-page");
    const layouts = content.filter(n => n.name === "text:p").flatMap(paragraph => {
      const style = content.find(n => n.name === "style:style" && attr(n, "style:name") === attr(paragraph, "text:style-name"));
      const masterName = style && attr(style, "style:master-page-name");
      if (!masterName) return [];
      const master = masters.find(n => attr(n, "style:name") === masterName)!;
      return [styles.find(n => n.name === "style:page-layout" && attr(n, "style:name") === attr(master, "style:page-layout-name"))!];
    });
    layouts.unshift(styles.find(n => n.name === "style:page-layout")!);
    margins = layouts.map(layout => {
      if (!layout) return sides.map(() => 72 * 2 / 2.54);
      const props = layout.children.find(n => n.name === "style:page-layout-properties")!;
      assert.deepEqual([odtLength(attr(props, "fo:page-width")), odtLength(attr(props, "fo:page-height"))], [612, 792]);
      assert.equal(attr(props, "style:print-orientation") ?? "portrait", "portrait");
      return sides.map(side => odtLength(attr(props, `fo:margin-${side}`) ?? attr(props, "fo:margin")));
    });
  }
  assert.equal(margins.length, expected.length);
  margins.forEach((values, index) => sides.forEach((side, sideIndex) => {
    assert.ok(Math.abs(values[sideIndex]! - expected[index]![side]) < 0.02, `section ${index} ${side}: ${values[sideIndex]} != ${expected[index]![side]}`);
  }));
}

// Recorded single-side controls, wrapping, pagination and default -> local -> default.
// Exercise the retained and buffered renderers, with no live reference conversion.
for (const route of ["command", "sync"] as const)
for (const sample of recorded.cases)
  it(`matches recorded RTF section margins in PDF: ${sample.name} (${route})`, async () => {
    const input = encode(sample.rtf);
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
    checkPdf(await convert(input, route, "pdf"), sample.pages);
  });
for (const route of ["command", "async"] as const)
for (const sample of recorded.cases)
  it(`retains RTF section margins in ${sample.format}: ${sample.name} (${route})`, async () => {
    const output = await convert(encode(sample.rtf), route, sample.format);
    checkEditable(output, sample.format, sample.margins);
    if (sample.format === "docx")
      checkPdf(await convert(output, "command", "pdf", sample.format), sample.pages);
    else if (sample.margins.length === 1) {
      // Local and global controls have identical current-section output in the
      // recorded oracle. Check the full package, including unaffected content.
      let global = sample.rtf;
      for (const word of ["margl", "margr", "margt", "margb"]) global = global.replaceAll(word + "sxn", word);
      if (global !== sample.rtf)
        assert.deepEqual(readZipArchiveEntries(output), readZipArchiveEntries(await convert(encode(global), route, "odt")));
    }
  });

for (const route of ["file", "async"] as const)
it(`exposes section margins through the ${route} wrapper`, async () => {
  const sample = recorded.cases.find(c => c.name === "docx-sections-margins")!;
  checkPdf(await convert(encode(sample.rtf), route, "pdf"), sample.pages);
});

for (const route of ["command", "sync"] as const)
for (const word of ["margl", "margr", "margt", "margb"])
it(`keeps ${word} defaults across local changes, plain, pard and sectd (${route})`, async () => {
  const side = sides[["margl", "margr", "margt", "margb"].indexOf(word)]!;
  const input = encode(`{\\rtf1\\${word}1800\\sectd\\${word}sxn2880\\plain\\pard First\\par\\sect Second\\par\\sect\\sectd Third\\par\\sect\\${word}sxn3600\\${word}2160 Fourth\\par\\sect\\sectd Fifth}`);
  const margins = [144, 144, 90, 108, 108].map(value => ({left: 72, right: 72, top: 72, bottom: 72, [side]: value}));
  checkEditable(await convert(input, route, "docx"), "docx", margins);
});

for (const route of ["command", "sync"] as const)
it(`restores implicit defaults and accepts zero section margins (${route})`, async () => {
  const input = encode(String.raw`{\rtf1\marglsxn0\margrsxn0\margtsxn0\margbsxn0{\*\unknown\margl2880\sectd} First\par\sect\sectd Second}`);
  checkEditable(await convert(input, route, "docx"), "docx", [
    {left: 0, right: 0, top: 0, bottom: 0}, {left: 72, right: 72, top: 72, bottom: 72}
  ]);
});
