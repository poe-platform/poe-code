import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-column-count/reference.json" with {type: "json"};

const encoder = new TextEncoder();
async function convert(input: Uint8Array, route: "sync" | "bytes" | "file" | "soffice" | "libreoffice", failure = false) {
  const original = input.slice(), previous = encoder.encode("existing PDF"), fs = createMemoryFuseFileSystem();
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await (route === "soffice" ? createSofficeCommand() : createLibreofficeCommand()).execute({command: route, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    const diagnostic = "stderr" in result ? result.stderr : stderr;
    assert.equal(result.exitCode, failure ? 1 : 0, diagnostic);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const output = route === "sync" || route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    if (failure) {
      assert.ok(diagnostic.toLowerCase().includes("column"), diagnostic);
      assert.deepEqual(output, previous);
      return [];
    }
    const pdf = PdfDocument.load(output);
    return Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList());
  } finally { await fs.destroy(); }
}
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) <= 0.11, `${actual} != ${expected}`);

// Unmodified DOCX inputs and recorded glyph positions from Matbee LibreOffice WASM 2.7.2.
// Three-column controls, four/five columns, 0/18pt gaps, explicit breaks,
// 70 paragraphs, and count*36+2 paragraphs reaching every column and the next page.
// The retained renderer gets the full-page matrix. The synchronous renderer's
// page transitions use the compact three-row pages below to keep tests fast.
for (const route of ["sync", "bytes"] as const) for (const [name, pages] of Object.entries(reference).filter(([name]) => route === "bytes" || name.endsWith("-breaks")))
it(`matches recorded column count geometry: ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-column-count/${name}.docx`, import.meta.url)));
  const actual = await convert(input, route);
  assert.equal(actual.length, pages.length);
  for (const [page, lines] of pages.entries()) {
    const glyphs = actual[page]!.glyphs;
    assert.equal(glyphs.map(g => g.unicode).join("").trimEnd(), lines.map(line => line.text.trimEnd()).join(""));
    let offset = 0;
    for (const line of lines) {
      for (const [index, x] of line.x.slice(0, line.text.trimEnd().length).entries()) {
        const glyph = glyphs[offset + index]!;
        near(glyph.matrix[4], x); near(glyph.baselineY, line.y);
      }
      offset += line.text.trimEnd().length;
    }
  }
});

// Synthetic column geometry uses unkerned advances; omitted w:kern enables kerning.
const paragraph = (text: string) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="360" w:lineRule="exact"/><w:widowControl w:val="0"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/><w:kern w:val="0"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
const fixture = (count: string, gap = 0, body = paragraph("A"), height = 15840) => createStoredZipArchive({"word/document.xml": encoder.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="${height}"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/><w:cols w:num="${count}" w:space="${gap}"/></w:sectPr></w:body></w:document>`)});

// Origins recorded from Matbee LibreOffice WASM 2.7.2: four fractional-twip
// regressions and six exact controls. Each tuple gives count, gap and frame
// origins; Writer's text paint starts 0.1pt inside each frame.
const automaticColumns = [
  [3, 360, [90, 240, 390]],
  [3, 362, [90, 240, 390]],
  [4, 360, [90, 202.5, 315, 427.5]],
  [5, 362, [90, 180, 270, 360, 450]],
  [6, 360, [90, 165, 240, 315, 390, 465]],
  [7, 360, [90, 154.25, 218.5, 282.75, 347, 411.25, 475.5]],
  [7, 0, [90, 151.7, 213.4, 275.1, 336.8, 398.5, 460.2]],
  [8, 360, [90, 146.25, 202.5, 258.75, 315, 371.25, 427.5, 483.75]],
  [8, 0, [90, 144, 198, 252, 306, 360, 414, 468]],
  [10, 360, [90, 135, 180, 225, 270, 315, 360, 405, 450, 495]]
] as const;
for (const route of ["sync", "bytes", "file", "soffice", "libreoffice"] as const)
for (const [count, gap, origins] of automaticColumns) {
  if (route !== "sync" && route !== "bytes" && (count !== 7 || gap !== 360)) continue;
  it(`allocates automatic columns in whole twips (${count}, ${gap}, ${route})`, async () => {
    const labels = Array.from({length: count}, (_, index) => `C${index + 1}`);
    const body = labels.map((label, index) => paragraph(label).replace("<w:t>", `${index ? '<w:br w:type="column"/>' : ""}<w:t>`)).join("");
    const pages = await convert(fixture(String(count), gap, body), route);
    assert.equal(pages.length, 1);
    const {glyphs} = pages[0]!;
    assert.equal(glyphs.map(g => g.unicode).join(""), labels.join(""));
    for (const [index, x] of origins.entries()) {
      const glyph = glyphs[index * 2]!;
      assert.ok(Math.abs(glyph.matrix[4] - (x + 0.1)) < 1e-8, `${glyph.matrix[4]} != ${x + 0.1}`);
      assert.equal(glyph.baselineY, 705.6);
    }
    assert.ok(glyphs.every(g => g.fontSize === 12 && g.fontName === "LiberationSans"));
  });
}

for (const route of ["sync", "bytes"] as const)
it(`wraps within integer columns and uses the final column remainder (${route})`, async () => {
  // A A needs between 19.25 and 19.5pt. The 27pt inset leaves 19.25pt in
  // each ordinary column, and 19.5pt in the last column including its remainder.
  const body = Array.from({length: 7}, (_, index) => paragraph("A A")
    .replace("<w:pPr>", '<w:pPr><w:ind w:left="540"/>')
    .replace("<w:t>", `${index ? '<w:br w:type="column"/>' : ""}<w:t>`)).join("");
  const pages = await convert(fixture("7", 360, body), route);
  assert.equal(pages.length, 1);
  for (const [index, x] of automaticColumns[5][2].entries()) {
    const glyphs = pages[0]!.glyphs.filter(g => g.unicode === "A" && g.matrix[4] >= x && g.matrix[4] < x + 46.5);
    assert.equal(glyphs.length, 2);
    assert.ok(Math.abs(glyphs[0]!.matrix[4] - (x + 27.1)) < 1e-8);
    assert.equal(glyphs[0]!.baselineY, 705.6);
    assert.equal(glyphs[1]!.baselineY, index === 6 ? 705.6 : 687.6);
  }
});

for (const count of [3, 4, 5]) for (const gap of [0, 360])
it(`flows through every column and the next page (${count}, ${gap}, sync)`, async () => {
  const labels = Array.from({length: count * 3 + 2}, (_, index) => `Row ${index + 1}.`);
  const pages = await convert(fixture(String(count), gap, labels.map(paragraph).join(""), 3960), "sync");
  assert.equal(pages.length, 2);
  for (const [page, display] of pages.entries()) {
    const expected = labels.slice(page * count * 3, (page + 1) * count * 3);
    assert.equal(display.glyphs.map(g => g.unicode).join(""), expected.join(""));
    let offset = 0;
    for (const [index, label] of expected.entries()) {
      const glyph = display.glyphs[offset]!;
      near(glyph.matrix[4], 90 + Math.floor(index / 3) * (432 + gap / 20) / count);
      near(glyph.baselineY, 111.6 - index % 3 * 18);
      offset += label.length;
    }
  }
});

for (const route of ["file", "soffice", "libreoffice"] as const) {
  it(`preserves five-column output through the ${route} API`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/docx-column-count/column-limits-next-count-c5-g360-breaks.docx", import.meta.url)));
    assert.deepEqual(await convert(input, route), await convert(input, "bytes"));
  });
  it(`rejects unusable column widths atomically through the ${route} API`, async () => {
    await convert(fixture("8641"), route, true);
  });
}
for (const route of ["sync", "bytes"] as const) {
  for (const [count, gap] of [[24, 0], [4, 2400]] as const) it(`accepts ordinary 18pt column widths (${count}, ${gap}, ${route})`, async () => {
    const body = '<w:p><w:r><w:t>A</w:t>' + '<w:br w:type="column"/><w:t>A</w:t>'.repeat(count - 1) + '</w:r></w:p>';
    const pages = await convert(fixture(String(count), gap, body), route);
    assert.equal(pages.length, 1);
    assert.equal(pages[0]!.glyphs.map(g => g.unicode).join(""), "A".repeat(count));
    for (const [index, glyph] of pages[0]!.glyphs.entries()) near(glyph.matrix[4], 90 + index * (18 + gap / 20));
  });
  for (const [count, gap] of [["8641", 0], ["4", 2880], ["4", 3000], ["9007199254740991", 0], ["9007199254740992", 0], ["9".repeat(310), 0], ["0", 0], ["-4", 0], ["4.0", 0], ["4e0", 0], [" 4", 0], ["", 0]] as const)
  it(`rejects invalid or unusable column count/width (${count}, ${gap}, ${route})`, async () => {
    await convert(fixture(count, gap), route, true);
  });
  it(`wraps text within five narrow columns without losing content (${route})`, async () => {
    const text = "alpha beta gamma delta epsilon ".repeat(5) + "W".repeat(50);
    const pages = await convert(fixture("5", 360, paragraph(text), 3960), route);
    assert.ok(pages.length > 1);
    const glyphs = pages.flatMap(page => page.glyphs);
    assert.equal(glyphs.map(g => g.unicode).join("").split(" ").join(""), text.split(" ").join(""));
    for (const glyph of glyphs) {
      const column = Math.floor((glyph.matrix[4] - 90) / 90);
      assert.ok(column >= 0 && column < 5);
      assert.ok(glyph.bbox[0] >= 90 + column * 90 && glyph.bbox[2] <= 162 + column * 90);
    }
  });
}

// Recorded Matbee LibreOffice WASM 2.7.2 frame origins, including normalization
// of a one-point first column to 0.95pt. Do not enlarge narrow physical frames.
const narrowColumns = [[20, 91.05], [40, 92.1], [160, 98.05], [220, 101.05],
  [240, 102.05], [359, 108], [360, 108.05], [361, 108.15]] as const;
const explicitFixture = (width: string, second: string, text = "i", size = 2, gap = 0) => createStoredZipArchive({
  "word/document.xml": encoder.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="${size * 30}" w:lineRule="exact"/><w:widowControl w:val="0"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="${size * 2}"/><w:kern w:val="0"/></w:rPr><w:t>${text}</w:t><w:br w:type="column"/><w:t>B</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/><w:cols w:num="2" w:space="0" w:equalWidth="0"><w:col w:w="${width}" w:space="${gap}"/><w:col w:w="${second}"/></w:cols></w:sectPr></w:body></w:document>`)
});
for (const route of ["sync", "bytes", "file", "soffice", "libreoffice"] as const) {
  for (const [width, nextX] of narrowColumns) for (const text of width >= 240 ? ["i", "A", "AA"] : ["i"]) {
    if (route !== "sync" && route !== "bytes" && width !== 20 && !(width === 240 && text === "AA")) continue;
    it(`retains usable narrow column geometry (${width}, ${text}, ${route})`, async () => {
      const size = text === "i" ? 2 : 12;
      const pages = await convert(explicitFixture(String(width), String(8640 - width), text, size), route);
      assert.equal(pages.length, 1);
      const {glyphs} = pages[0]!;
      assert.equal(glyphs.map(g => g.unicode).join(""), text + "B");
      for (const [index, glyph] of glyphs.entries()) {
        const x = index === text.length ? nextX : index === 1 && width !== 240 ? 98.092 : 90.1;
        const y = 792 - (size === 2 ? 74.4 : 86.4) - (text === "AA" && width === 240 && index === 1 ? 18 : 0);
        assert.ok(Math.abs(glyph.matrix[4] - x) < 0.001, `${glyph.matrix[4]} != ${x}`);
        assert.ok(Math.abs(glyph.baselineY - y) < 0.001, `${glyph.baselineY} != ${y}`);
        assert.equal(glyph.fontSize, size);
        assert.equal(glyph.fontName, "LiberationSans");
      }
    });
  }
  for (const [width, second] of [["0", "8640"], ["-1", "8641"], ["NaN", "8640"], ["9".repeat(310), "1"], ["9007199254740992", "1"], ["20", "8600"]])
    it(`rejects invalid or zero resolved explicit frames (${width}, ${route})`, async () => {
      await convert(explicitFixture(width!, second!), route, true);
    });
}
for (const route of ["sync", "bytes"] as const) for (const [count, gap] of [[25, 0], [4, 2401]])
  it(`accepts usable automatic columns below 18pt (${count}, ${gap}, ${route})`, async () => {
    const pages = await convert(fixture(String(count), gap, paragraph("A")), route);
    assert.equal(pages.length, 1);
    assert.equal(pages[0]!.glyphs.map(g => g.unicode).join(""), "A");
  });

for (const failure of ["input limit", "output limit", "cancel publication", "storage"] as const)
it(`preserves narrow column inputs and existing output on ${failure}`, async t => {
  const input = explicitFixture("240", "8400", "AA", 12), previous = encoder.encode("existing PDF");
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  if (failure === "storage") t.mock.method(PagedStorage.prototype, "write", async () => {throw new Error("storage unavailable");});
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (failure === "cancel publication") controller.abort();
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(backing, "/input.docx", input); await writeFuseFile(backing, "/input.pdf", previous);
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {};
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits, stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "cancel publication") await assert.rejects(operation, {name: "AbortError"});
    else if (failure === "storage") await assert.rejects(operation, {message: "storage unavailable"});
    else await assert.rejects(operation, {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await backing.destroy(); }
});

for (const route of ["sync", "bytes", "file", "soffice", "libreoffice"] as const)
it(`rejects an explicit frame rounded to zero (${route})`, async () => {
  await convert(explicitFixture("1", "8638", "i", 2, 1), route, true);
});
