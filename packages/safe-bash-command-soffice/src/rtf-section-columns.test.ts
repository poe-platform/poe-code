import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-section-columns.json" with {type: "json"};
import spacing from "./fixtures/rtf-column-spacing.json" with {type: "json"};
import widths from "./fixtures/rtf-column-widths.json" with {type: "json"};
import breaks from "./fixtures/rtf-column-breaks.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
const compact = (text: string) => text.split(/\s+/u).join("");
async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync", format: string, extension = "rtf", success = true) {
  const fs = createMemoryFuseFileSystem(), original = input.slice(), previous = encode("previous output");
  const source = `/input.${extension}`, destination = `/input.${format}`, files = new Map([[source, input], [destination, previous]]);
  const args = ["--headless", "--convert-to", format, "--outdir", "/", source];
  let stderr = "";
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, source, input); await writeFuseFile(fs, `/input.${format}`, previous);
    const buffered = route === "sync" || route === "async";
    const result = buffered ? await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, success ? 0 : 1, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(buffered ? files.get(source) : await readFuseFile(fs, source), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [source.slice(1), `input.${format}`].sort());
    const output = buffered ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`);
    if (!success) assert.deepEqual(output, previous);
    return output;
  } finally {await fs.destroy();}
}
function columns(bytes: Uint8Array, format: string) {
  const parts = readZipArchiveEntries(bytes), name = format === "docx" ? "word/document.xml" : "content.xml";
  const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get(name)), {retainContent: true}))];
  if (format === "docx") {
    const sections = nodes.filter(n => n.name === "w:sectPr");
    return (sections.length ? sections : [undefined]).map(section => {
      const cols = section?.children.find(n => n.name === "w:cols");
      return cols ? Number(attr(cols, "w:num") ?? 1) : 1;
    });
  }
  return nodes.filter(n => n.name === "text:section").map(section => {
    const style = nodes.find(n => n.name === "style:style" && attr(n, "style:name") === attr(section, "text:style-name"))!;
    const props = style.children.find(n => n.name === "style:section-properties")!, cols = props.children.find(n => n.name === "style:columns")!;
    assert.equal(attr(props, "text:dont-balance-text-columns"), "true");
    return Number(attr(cols, "fo:column-count"));
  });
}
function gaps(bytes: Uint8Array, format: string): number[][] {
  const parts = readZipArchiveEntries(bytes);
  const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get(format === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true}))];
  if (format === "docx") return nodes.filter(node => node.name === "w:cols").map(node => node.children.length
    ? node.children.slice(0, -1).map(column => Number(attr(column, "w:space") ?? 0) / 20)
    : Array.from({length: Number(attr(node, "w:num") ?? 1) - 1}, () => Number(attr(node, "w:space") ?? 720) / 20));
  const points = (value: string) => Number.parseFloat(value) * (value.endsWith("mm") ? 72 / 25.4 : 1);
  return nodes.filter(node => node.name === "text:section").map(section => {
    const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(section, "text:style-name"))!;
    const columns = [...elements(style)].find(node => node.name === "style:columns")!;
    const gap = attr(columns, "fo:column-gap");
    return gap !== undefined ? Array.from({length: Number(attr(columns, "fo:column-count")) - 1}, () => points(gap))
      : columns.children.slice(0, -1).map((column, index) => points(attr(column, "fo:end-indent") ?? "0pt") + points(attr(columns.children[index + 1]!, "fo:start-indent") ?? "0pt"));
  });
}

for (const route of ["command", "async"] as const) for (const sample of widths.cases)
for (const format of ["docx", "odt"])
it(`retains explicit editable widths: ${sample.name} (${route}, ${format})`, async () => {
  const output = await convert(encode(sample.rtf), route, format);
  assert.deepEqual(columns(output, format), [2]);
  assert.deepEqual(gaps(output, format), [[36]]);
  const parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get(format === "docx" ? "word/document.xml" : "content.xml"))))];
  if (format === "docx") {
    const cols = nodes.find(node => node.name === "w:cols")!;
    assert.equal(attr(cols, "w:equalWidth"), "0");
    assert.equal(cols.children.length, 2);
    if (sample.name.startsWith("docx")) assert.deepEqual(cols.children.map(node => Number(attr(node, "w:w")) / 20), sample.widths);
    else assert.deepEqual(cols.children.map(node => Number(attr(node, "w:w"))), [3092, 6160]);
  } else {
    const cols = nodes.find(node => node.name === "style:columns")!;
    // Recorded ODT unequal weights include half of the fixed 36pt gap.
    const expected = sample.name.includes("reverse") ? [42849, 22686]
      : sample.name === "docx-explicit-equal" ? [32767, 32768] : [22685, 42850];
    assert.deepEqual(cols.children.map(node => Number.parseInt(attr(node, "style:rel-width")!)), expected);
  }
});

for (const route of ["command", "async"] as const)
it(`associates widths with column numbers and retains section defaults (${route})`, async () => {
  const source = String.raw`{\rtf1\margl1440\margr1440\sectd\cols2\colno2\colw5760\colno1\colw2880\colsr720\plain\pard First\par\sect Second\par\sect\sectd\cols2 Third\par}`;
  const output = await convert(encode(source), route, "docx");
  const nodes = [...elements(parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("word/document.xml"))))];
  assert.deepEqual(nodes.filter(node => node.name === "w:cols").map(node => node.children.map(col => Number(attr(col, "w:w")))), [[2880, 5760], [2880, 5760], []]);
  assert.deepEqual(gaps(output, "docx"), [[36], [36], [36]]);
  const ignored = String.raw`{\rtf1\cols2{\*\unknown\colno1\colw20}\colno0\colw20\colno3\colw20 Body\par}`;
  const document = new TextDecoder().decode(readZipArchiveEntries(await convert(encode(ignored), route, "docx")).get("word/document.xml"));
  assert.equal([...elements(parseXml(document))].filter(node => node.name === "w:col").length, 0);
});

for (const route of ["command", "sync"] as const) for (const format of ["pdf", "docx", "odt"])
it(`rejects unusable explicit widths atomically (${route}, ${format})`, async () => {
  for (const controls of [String.raw`\cols2\colno1\colw0\colno2\colw100`, String.raw`\cols2\colno1\colw100`,
    String.raw`\cols2\colno1\colw100\colsr2147483647\colno2\colw100`, String.raw`\cols2147483647\colno2147483647\colw100`])
    await convert(encode(`{\\rtf1${controls} Body\\par}`), route, format, "rtf", false);
});

for (const route of ["command", "async"] as const) for (const sample of spacing.cases)
it(`preserves recorded editable column spacing: ${sample.name} (${route})`, async () => {
  const format = sample.name.startsWith("odt") ? "odt" : "docx";
  const output = await convert(encode(sample.rtf), route, format);
  const actual = gaps(output, format);
  assert.equal(actual.length, 1); assert.equal(actual[0]!.length, 1);
  assert.ok(Math.abs(actual[0]![0]! - sample.gap) < 0.05, `${actual[0]} vs ${sample.gap}`);
});
for (const route of ["command", "async"] as const) for (const format of ["docx", "odt"])
it(`keeps section-local gaps, zero, and resets (${route}, ${format})`, async () => {
  const source = String.raw`{\rtf1\sectd\cols2\colsx1440\plain\pard First\par\sect Second\par\sect\colsx0 Third\par\sect\sectd\cols2 Fourth\par}`;
  assert.deepEqual(gaps(await convert(encode(source), route, format), format), [[72], [72], [0], [36]]);
  const explicit = String.raw`{\rtf1\sectd\cols2\colsx1440\colno1\colw4680\colsr0\colno2\colw4680 First\par\sect\sectd\cols2 Second\par}`;
  assert.deepEqual(gaps(await convert(encode(explicit), route, format), format), [[0], [36]]);
  assert.deepEqual(gaps(await convert(encode(String.raw`{\rtf1\cols2{\*\unknown\colsx0\colno1\colsr0} Body\par}`), route, format), format), [[36]]);
});
// Explicit margins isolate reopened columns from the ODT default-page fallback.
for (const format of ["docx", "odt"]) for (const name of ["docx-gap", "docx-zero-gap", "docx-explicit-gap", "docx-unequal", "docx-unequal-reverse", "docx-explicit-equal"])
it(`reopens ${name} spacing from ${format}`, async () => {
  const sample = [...spacing.cases, ...widths.cases].find(sample => sample.name === name)!;
  const editable = await convert(encode(sample.rtf), "command", format);
  const pdf = PdfDocument.load(await convert(editable, "command", "pdf", format));
  assert.equal(pdf.pageCount, sample.pages.length);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs, text = glyphs.map(glyph => glyph.unicode).join("");
  assert.equal(compact(text), compact(sample.pages[0]!.text));
  for (const start of sample.pages[0]!.starts) {
    const glyph = glyphs[text.indexOf(start.text)]; assert.ok(glyph, start.text);
    assert.ok(Math.abs(glyph.matrix[4] - start.origin[0]!) < 0.12, `${start.text}: ${glyph.matrix[4]} vs ${start.origin[0]}`);
  }
});
for (const format of ["docx", "odt"]) for (const explicit of [false, true])
it(`keeps distinct explicit gaps and page margins in ${format} (widths=${explicit})`, async () => {
  const source = String.raw`{\rtf1\margl1440\margr1440\margt1440\margb1440\sectd\cols3\colno1\colsr1440\colno2\colsr360\colno3` +
    (explicit ? String.raw`\colno1\colw1800\colno2\colw2520\colno3\colw3240` : "") + String.raw` Body\par}`;
  const output = await convert(encode(source), "command", format), actual = gaps(output, format);
  assert.equal(actual.length, 1); assert.equal(actual[0]!.length, 2);
  for (const [index, expected] of [72, 18].entries()) assert.ok(Math.abs(actual[0]![index]! - expected) < 0.05);
  const part = format === "docx" ? "word/document.xml" : "styles.xml";
  const geometry = (bytes: Uint8Array) => [...elements(parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get(part))))]
    .filter(node => ["w:pgMar", "w:pgSz", "style:page-layout-properties"].includes(node.name)).map(node => node.attributes);
  const baseline = await convert(encode(source.replace("\\colsr1440", "\\colsr0").replace("\\colsr360", "\\colsr0")), "command", format);
  assert.deepEqual(geometry(output), geometry(baseline));
});
for (const route of ["command", "sync"] as const)
it(`rejects unusable gaps and bounds explicit metadata (${route})`, async () => {
  for (const controls of [String.raw`\cols2\colsx2147483647`, String.raw`\cols2\colno1\colsr2147483647`, String.raw`\cols2147483647\colno2147483647\colsr0`])
    await convert(encode(`{\\rtf1${controls} Body\\par}`), route, "pdf", "rtf", false);
});

// Recorded WASM pages exercise both implementations without running an oracle in CI.
for (const route of ["command", "sync"] as const) for (const sample of [...recorded.cases, ...spacing.cases.filter(sample => !widths.cases.some(width => width.name === sample.name)), ...widths.cases, ...breaks.cases])
it(`flows recorded RTF section columns: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const pdf = PdfDocument.load(await convert(input, route, "pdf"));
  assert.equal(pdf.pageCount, sample.pages.length);
  for (const [index, expected] of sample.pages.entries()) {
    const page = pdf.getPage(index), glyphs = page.evaluateDisplayList().glyphs;
    const text = glyphs.map(g => g.unicode).join("");
    assert.equal(compact(text), compact(expected.text));
    for (const start of expected.starts) {
      const offset = text.indexOf(start.text), glyph = glyphs[offset];
      assert.ok(offset >= 0 && glyph, start.text);
      // The separately tracked RTF body origin differs by 0.1pt.
      assert.ok(Math.abs(glyph.matrix[4] - start.origin[0]!) < 0.12, `${start.text}: x=${glyph.matrix[4]}, expected ${start.origin[0]}`);
      assert.ok(Math.abs(page.height - glyph.baselineY - start.origin[1]!) < 0.12);
    }
    // Relative origins isolate explicit-column integer rounding from the body origin.
    const first = expected.starts[0]!;
    for (const start of expected.starts.slice(1))
      assert.ok(Math.abs(glyphs[text.indexOf(start.text)]!.matrix[4] - glyphs[text.indexOf(first.text)]!.matrix[4]
        - (start.origin[0]! - first.origin[0]!)) < 0.01);
  }
});
for (const route of ["command", "async"] as const) for (const sample of recorded.cases)
it(`exports editable section columns: ${sample.name} (${route})`, async () => {
  const format = sample.name.startsWith("odt") ? "odt" : "docx";
  const output = await convert(encode(sample.rtf), route, format);
  assert.deepEqual(columns(output, format), format === "odt" && sample.count === 1 ? [] : [sample.count]);
});
for (const route of ["command", "async"] as const) for (const format of ["docx", "odt"])
it(`retains columns across text resets and restores defaults at sectd (${route}, ${format})`, async () => {
  const input = encode(String.raw`{\rtf1\sectd\cols3\plain\pard First\par\sect Second\par\sect\sectd Third\par}`);
  assert.deepEqual(columns(await convert(input, route, format), format), format === "docx" ? [3, 3, 1] : [3, 3]);
  const ignored = encode(String.raw`{\rtf1{\*\unknown\cols3} First\par}`);
  assert.deepEqual(columns(await convert(ignored, route, format), format), format === "docx" ? [1] : []);
});
for (const route of ["file", "async"] as const)
it(`exposes column flow through the ${route} wrapper`, async () => {
  const sample = widths.cases.find(c => c.name === "docx-unequal")!;
  const pdf = PdfDocument.load(await convert(encode(sample.rtf), route, "pdf"));
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs, text = glyphs.map(glyph => glyph.unicode).join("");
  assert.ok(Math.abs(glyphs[text.indexOf("Row49")]!.matrix[4] - sample.pages[0]!.starts[1]!.origin[0]!) < 0.12);
});
for (const format of ["docx", "odt"])
it(`keeps unbalanced columns when reopening exported ${format}`, async () => {
  // Explicit margins isolate column flow from the ODT reader's default-page fallback.
  const sample = recorded.cases.find(c => c.name === "docx-two")!;
  const editable = await convert(encode(sample.rtf), "command", format);
  const pdf = PdfDocument.load(await convert(editable, "command", "pdf", format));
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs, text = glyphs.map(g => g.unicode).join("");
  assert.equal(compact(text), compact(sample.pages[0]!.text));
  for (const start of sample.pages[0]!.starts) {
    const glyph = glyphs[text.indexOf(start.text)];
    assert.ok(glyph, start.text);
    assert.ok(Math.abs(glyph.matrix[4] - start.origin[0]!) < 0.12, `${start.text}: x=${glyph.matrix[4]}, expected ${start.origin[0]}`);
    assert.ok(Math.abs(792 - glyph.baselineY - start.origin[1]!) < 0.12, `${start.text}: y=${792 - glyph.baselineY}, expected ${start.origin[1]}`);
  }
});
for (const route of ["command", "sync"] as const)
it(`rejects unusable column counts before allocating frames (${route})`, async () => {
  await convert(encode(String.raw`{\rtf1\cols2147483647 Body\par}`), route, "pdf", "rtf", false);
});
for (const format of ["docx", "odt", "pdf"]) for (const mode of ["output limit", "cancel", "publish"] as const)
it(`cleans up column conversion and preserves the destination on ${mode} (${format})`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), handles = new Set<unknown>();
  const input = encode(breaks.cases.find(c => c.name === "docx-break-two")!.rtf.replace("\\cols2", "\\cols2\\linebetcol")), saved = encode("previous output");
  const fs = {...backing,
    async open(...args: Parameters<typeof backing.open>) {
      if (args[1]?.access === "write" && mode === "publish") throw failure;
      const handle = await backing.open(...args); handles.add(handle); return handle;
    },
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "publish") throw failure; return backing.publish!(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 65536); if (mode === "cancel") controller.abort(failure); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 65536); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, `/input.${format}`, saved);
    await assert.rejects(runSofficeFileCli(["--convert-to", format, "/input.rtf"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output limit" ? {maxOutputBytes: 8} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(backing, `/input.${format}`), saved);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.equal(handles.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.rtf", `input.${format}`].sort());
  } finally {await backing.destroy();}
});
it("keeps section columns independent across files in one conversion", async () => {
  const fs = createMemoryFuseFileSystem(), names = ["docx-gap", "docx-zero-gap", "docx-two", "docx-plain", "docx-three"];
  try {
    for (const name of names) await writeFuseFile(fs, `/${name}.rtf`, encode([...spacing.cases, ...recorded.cases].find(c => c.name === name)!.rtf));
    assert.equal((await runSofficeFileCli(["--convert-to", "pdf", ...names.map(name => `/${name}.rtf`)], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}
    })).exitCode, 0);
    for (const name of names) {
      const pdf = PdfDocument.load(await readFuseFile(fs, `/${name}.pdf`));
      assert.equal(pdf.pageCount, name === "docx-plain" ? 2 : 1);
      const sample = spacing.cases.find(c => c.name === name);
      if (sample) {
        const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs, text = glyphs.map(glyph => glyph.unicode).join("");
        assert.ok(Math.abs(glyphs[text.indexOf("Row49")]!.matrix[4] - sample.pages[0]!.starts[1]!.origin[0]!) < 0.12);
      }
    }
  } finally {await fs.destroy();}
});

for (const route of ["command", "async"] as const) for (const sample of breaks.cases) for (const format of ["docx", "odt"])
it(`exports explicit column breaks: ${sample.name} (${route}, ${format})`, async () => {
  const output = await convert(encode(sample.rtf), route, format);
  const nodes = [...elements(parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get(format === "docx" ? "word/document.xml" : "content.xml"))))];
  const kind = sample.name.includes("break-one") ? "page" : "column";
  const expected = sample.rtf.split("\\column").length - 1;
  if (format === "docx") assert.deepEqual(nodes.filter(node => node.name === "w:br").map(node => attr(node, "w:type")), Array.from({length: expected}, () => kind));
  else {
    const paragraphs = nodes.filter(node => node.name === "text:p");
    const actual = paragraphs.flatMap(paragraph => {
      const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(paragraph, "text:style-name"));
      const properties = style?.children.find(node => node.name === "style:paragraph-properties");
      const value = properties && attr(properties, "fo:break-before");
      return value ? [value] : [];
    });
    assert.deepEqual(actual, Array.from({length: expected}, () => kind));
  }
  assert.deepEqual(columns(output, format), kind === "page" ? format === "odt" ? [] : [1] : [sample.name.includes("three") ? 3 : 2]);
});
for (const format of ["docx", "odt"]) for (const name of ["docx-break-two", "docx-break-three-closed", "docx-break-overflow-closed", "docx-break-one-closed"])
it(`reopens explicit breaks from ${format}: ${name}`, async () => {
  const sample = breaks.cases.find(sample => sample.name === name)!;
  const editable = await convert(encode(sample.rtf), "command", format);
  const pdf = PdfDocument.load(await convert(editable, "command", "pdf", format));
  assert.equal(pdf.pageCount, sample.pages.length);
  for (const [index, expected] of sample.pages.entries()) {
    const page = pdf.getPage(index), glyphs = page.evaluateDisplayList().glyphs;
    const text = glyphs.map(glyph => glyph.unicode).join("");
    assert.equal(compact(text), compact(expected.text));
    for (const start of expected.starts) {
      const glyph = glyphs[text.indexOf(start.text)]; assert.ok(glyph, start.text);
      assert.ok(Math.abs(glyph.matrix[4] - start.origin[0]!) < 0.12, `${start.text}: x=${glyph.matrix[4]}`);
      assert.ok(Math.abs(page.height - glyph.baselineY - start.origin[1]!) < 0.12, `${start.text}: y=${page.height - glyph.baselineY}`);
    }
  }
});
for (const route of ["file", "async"] as const)
it(`exposes explicit column breaks through ${route}`, async () => {
  const sample = breaks.cases.find(sample => sample.name === "docx-break-overflow-closed")!;
  const pdf = PdfDocument.load(await convert(encode(sample.rtf), route, "pdf"));
  assert.equal(pdf.pageCount, 2);
  assert.equal(pdf.getPage(1).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), "After");
});

for (const route of ["command", "sync"] as const)
it(`keeps column breaks distinct from pages and restores section defaults (${route})`, async () => {
  const source = String.raw`{\rtf1\sectd\cols2\plain\pard Before{\*\unknown\column}\column After\par\sect\sectd Single\column Next\par}`;
  const output = await convert(encode(source), route, "docx");
  const nodes = [...elements(parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("word/document.xml"))))];
  assert.deepEqual(nodes.filter(node => node.name === "w:br").map(node => attr(node, "w:type")), ["column", "page"]);
  assert.deepEqual(columns(output, "docx"), [2, 1]);
  const sample = breaks.cases.find(sample => sample.name === "docx-break-two")!;
  const pdf = PdfDocument.load(await convert(encode(sample.rtf.replace("\\column", "\\page")), route, "pdf"));
  assert.equal(pdf.pageCount, 2);
  const glyphs = pdf.getPage(1).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "After");
  assert.ok(Math.abs(glyphs[0]!.matrix[4] - 72.1) < 0.12);
});
for (const route of ["command", "sync"] as const)
it(`preserves run formatting across an inline column break (${route})`, async () => {
  const source = String.raw`{\rtf1\sectd\cols2\b Before\column After\b0 Plain\par}`;
  const output = await convert(encode(source), route, "docx");
  const nodes = [...elements(parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("word/document.xml")), {retainContent: true}))];
  const runs = nodes.filter(node => node.name === "w:r" && node.children.some(child => child.name === "w:t"));
  assert.deepEqual(runs.map(run => run.children.find(node => node.name === "w:t")!.text), ["Before", "After", "Plain"]);
  assert.deepEqual(runs.map(run => [...elements(run)].some(node => node.name === "w:b")), [true, true, false]);
});
