import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  if (node.localName === "tab") return "\t";
  if (node.localName === "line-break") return "\n";
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
const alignments = ["left", "center", "right"];
function input(paragraphs: string[], properties = "", lineBreak = "<w:br/>", before: (number | undefined)[] = [], after: (number | undefined)[] = [], line: string[] = []) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const story = paragraphs.map((value, index) => `<w:p><w:pPr><w:jc w:val="${alignments[index % alignments.length]}"/>${before[index] === undefined && after[index] === undefined && !line[index] ? "" : `<w:spacing ${line[index] ?? ""}${before[index] === undefined ? "" : ` w:before="${before[index]}"`}${after[index] === undefined ? "" : ` w:after="${after[index]}"`}/>`}</w:pPr>${value ? `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${value.replaceAll("\n", `</w:t>${lineBreak}<w:t xml:space="preserve">`).replaceAll("\t", "</w:t><w:tab/><w:t>")}</w:t></w:r>` : ""}</w:p>`).join("");
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
    "word/header.xml": encode(`<w:hdr ${ns}>${story}</w:hdr>`),
    "word/footer.xml": encode(`<w:ftr ${ns}>${story}</w:ftr>`)
  });
}
function inspect(output: Uint8Array, paragraphs: string[], before?: (number | undefined)[], after?: (number | undefined)[], line?: string[]) {
  const parts = readZipArchiveEntries(output);
  const settings = [...elements(parseXml(decode(parts.get("settings.xml")), {retainContent: true}))];
  const shrinking = settings.filter(node => node.localName === "config-item" && attr(node, "name") === "PropLineSpacingShrinksFirstLine");
  assert.equal(shrinking.length, 1, "Writer must retain DOCX first-line shrinking");
  assert.equal(attr(shrinking[0]!, "type"), "boolean");
  assert.equal(text(shrinking[0]!), "true");
  const styles = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))];
  for (const kind of ["header", "footer"]) {
    const story = styles.find(node => node.localName === kind);
    assert.ok(story);
    const actual = story.children.filter(node => node.localName === "p");
    assert.deepEqual(actual.map(text), paragraphs.length ? paragraphs : [""], kind);
    assert.equal([...elements(story)].filter(node => node.localName === "line-break").length,
      paragraphs.reduce((count, paragraph) => count + paragraph.split("\n").length - 1, 0), kind);
    if (paragraphs.length) assert.deepEqual(actual.map((paragraph, index) => {
      const style = styles.find(node => node.localName === "style" && attr(node, "name") === attr(paragraph, "style-name"));
      assert.ok(style);
      const properties = style.children.find(node => node.localName === "paragraph-properties")!;
      if (before) assert.equal(attr(properties, "margin-top"), `${(before[index] ?? 0) / 20}pt`, `${kind} paragraph ${index}`);
      if (after) assert.equal(attr(properties, "margin-bottom"), `${(after[index] ?? 0) / 20}pt`, `${kind} paragraph ${index}`);
      if (line) {
        assert.equal(attr(properties, "line-height") ?? attr(properties, "line-height-at-least"), line[index], `${kind} paragraph ${index}`);
        assert.equal(attr(properties, "line-spacing"), undefined);
      }
      return attr(properties, "text-align");
    }), paragraphs.map((_, index) => alignments[index % alignments.length]), kind);
  }
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  assert.deepEqual(content.filter(node => node.localName === "p").map(text), ["Body"]);
}

// Recorded LibreOffice WASM 2.7.2: First/Second in separate paragraphs emits
// zero text:line-break elements; one paragraph with w:br emits exactly one.
// Both reference rereads have a 12.65pt First/Second baseline interval.
for (const paragraphs of [[], [""], ["First"], ["First", "Second"], ["First\nSecond"], ["First\n"], ["\n"], ["", "First", "", "Second", ""], [" First \t\nSecond  \n", ""]]) {
  for (const properties of ["", '<w:b w:val="0"/><w:i w:val="0"/>']) {
    it(`keeps only authored story line breaks ${JSON.stringify(paragraphs)} (explicit defaults ${!!properties})`, async () => {
      const source = input(paragraphs, properties), original = source.slice(), files = new Map([["/source.docx", source]]);
      const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(source, original);
      inspect(files.get("/source.odt")!, paragraphs);
    });
  }
}

for (const lineBreak of ['<w:br w:type="textWrapping"/>', "<w:cr/>"])
  it(`preserves an explicit trailing ${lineBreak} in both stories`, async () => {
    const paragraphs = ["First\nSecond\n"], files = new Map([["/source.docx", input(paragraphs, "", lineBreak)]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    inspect(files.get("/source.odt")!, paragraphs);
  });

const mixed = ["First\nSecond\n", "", "Bold11\nTail", ""];
const mixedBefore = [240, 120, 0, undefined];
const mixedAfter = [120, 240, undefined, 0];
const mixedLine = ['w:line="362"', 'w:line="360" w:lineRule="exact"', 'w:line="400" w:lineRule="atLeast"', 'w:line="240" w:lineRule="auto"'];
// Recorded LibreOffice WASM 2.7.2: auto 240/480 exports 100%/200%,
// with First/Second baseline intervals of 12.65pt/25.30pt in both stories.
for (const [spacing, height] of [
  ["", "normal"], ['w:lineRule="auto"', "100%"],
  ['w:line="120" w:lineRule="auto"', "50%"],
  ['w:line="180" w:lineRule="auto"', "75%"],
  ['w:line="239" w:lineRule="auto"', "99%"],
  ['w:line="240" w:lineRule="auto"', "100%"],
  ['w:line="480" w:lineRule="auto"', "200%"],
  ['w:line="360"', "150%"],
  // Recorded LibreOffice WASM 2.7.2 header/footer controls: the 362 boundary
  // rounds through hundredths of a millimetre before becoming a percentage.
  ['w:line="360" w:lineRule="auto"', "150%"],
  ['w:line="361" w:lineRule="auto"', "150%"],
  ['w:line="362" w:lineRule="auto"', "151%"],
  ['w:line="363" w:lineRule="auto"', "151%"],
  ['w:line="333"', "138%"],
  ['w:line="360" w:lineRule="exact"', "18pt"],
  ['w:line="600" w:lineRule="atLeast"', "30pt"],
] as const) it(`preserves story line spacing ${spacing || "default"} and following resets`, async () => {
  const paragraphs = ["First\nSecond", "", "Single\nAgain", "Default\nAgain"];
  const source = input(paragraphs, "", "<w:br/>", [], [], [spacing, spacing, 'w:line="240"']);
  const original = source.slice(), files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(source, original);
  const output = files.get("/source.odt")!;
  inspect(output, paragraphs, undefined, undefined, [height, height, "100%", "normal"]);
  const styles = [...elements(parseXml(decode(readZipArchiveEntries(output).get("styles.xml"))))];
  const properties = styles.filter(node => node.localName === "paragraph-properties");
  assert.equal(properties.filter(node => attr(node, "line-height-at-least") !== undefined).length, spacing.includes("atLeast") ? 4 : 0);
});

it("rejects zero exact story line height without replacing existing output", async () => {
  const source = input(["First\nSecond"], "", "<w:br/>", [], [], ['w:line="0" w:lineRule="exact"']);
  const original = source.slice(), sentinel = encode("previous");
  const files = new Map([["/source.docx", source], ["/source.odt", sentinel]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Invalid DOCX line spacing"));
  assert.deepEqual(source, original);
  assert.deepEqual(files.get("/source.odt"), sentinel);
  assert.deepEqual([...files.keys()], ["/source.docx", "/source.odt"]);
});

for (const [line, height, defaultLine, defaultHeight] of [[480, "200%", 360, "150%"], [362, "151%", 361, "150%"], [361, "150%", 362, "151%"]] as const)
it(`preserves inherited story line spacing ${line}, default ${defaultLine}, and explicit single spacing resets`, async () => {
  const paragraphs = ["Inherited\nDouble", "Reset\nSingle", "Default\nHalf", ""];
  const parts = readZipArchiveEntries(input(paragraphs));
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  parts.set("word/styles.xml", encode(`<w:styles ${ns}><w:docDefaults><w:pPrDefault><w:pPr><w:spacing w:line="${defaultLine}"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:spacing w:line="${line}" w:lineRule="auto"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Double"><w:basedOn w:val="Base"/></w:style></w:styles>`));
  const story = paragraphs.map((value, index) => `<w:p><w:pPr><w:jc w:val="${alignments[index % alignments.length]}"/>${index < 2 ? '<w:pStyle w:val="Double"/>' : ""}${index === 1 ? '<w:spacing w:line="240" w:lineRule="auto"/>' : ""}</w:pPr><w:r><w:t>${value.replaceAll("\n", "</w:t><w:br/><w:t>")}</w:t></w:r></w:p>`).join("");
  for (const [kind, tag] of [["header", "hdr"], ["footer", "ftr"]])
    parts.set(`word/${kind}.xml`, encode(`<w:${tag} ${ns}>${story}</w:${tag}>`));
  const files = new Map([["/source.docx", createStoredZipArchive(Object.fromEntries(parts))]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, paragraphs, undefined, undefined, [height, "100%", defaultHeight, defaultHeight]);
});
// Recorded LibreOffice WASM 2.7.2: before=240 maps to a 12pt top margin,
// and after=240 maps to a 12pt bottom margin. Either increases the
// two-paragraph baseline interval from 12.65pt to 24.65pt.
for (const side of ["before", "after"] as const) {
  for (const spacing of [[undefined], [0], [240], [undefined, undefined], [240, 240], [240, 0], [240, undefined], [0, 120, undefined, 240, 0]])
    it(`preserves story paragraph space ${side} ${JSON.stringify(spacing)}`, async () => {
      const paragraphs = spacing.map((_, index) => index === 3 ? "" : `Paragraph ${index}`);
      const source = input(paragraphs, "", "<w:br/>", side === "before" ? spacing : [], side === "after" ? spacing : []), original = source.slice();
      const files = new Map([["/source.docx", source]]);
      const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(source, original);
      inspect(files.get("/source.odt")!, paragraphs, side === "before" ? spacing : undefined, side === "after" ? spacing : undefined);
    });

  it(`preserves inherited story space ${side} and explicit zero resets`, async () => {
    const paragraphs = ["Inherited", "Reset", "Default", ""];
    const parts = readZipArchiveEntries(input(paragraphs));
    parts.set("word/styles.xml", encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:pPrDefault><w:pPr><w:spacing w:${side}="60"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Spaced"><w:pPr><w:spacing w:${side}="240"/></w:pPr></w:style></w:styles>`));
    const story = paragraphs.map((value, index) => `<w:p><w:pPr><w:jc w:val="${alignments[index % alignments.length]}"/>${index < 2 ? '<w:pStyle w:val="Spaced"/>' : ""}${index === 1 ? `<w:spacing w:${side}="0"/>` : ""}</w:pPr><w:r><w:t>${value}</w:t></w:r></w:p>`).join("");
    for (const kind of ["header", "footer"]) {
      const tag = kind === "header" ? "hdr" : "ftr";
      parts.set(`word/${kind}.xml`, encode(`<w:${tag} xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${story}</w:${tag}>`));
    }
    const files = new Map([["/source.docx", createStoredZipArchive(Object.fromEntries(parts))]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    inspect(files.get("/source.odt")!, paragraphs, side === "before" ? [240, 0, 60, 60] : undefined, side === "after" ? [240, 0, 60, 60] : undefined);
  });
}

function mixedInput() {
  const parts = readZipArchiveEntries(input(mixed, "<w:b/>", "<w:br/>", mixedBefore, mixedAfter, mixedLine));
  for (const kind of ["header", "footer"]) parts.set(`word/${kind}.xml`, encode(decode(parts.get(`word/${kind}.xml`))
    .replace("Bold11", 'Bold</w:t></w:r><w:fldSimple w:instr="PAGE"><w:r><w:t>99</w:t></w:r></w:fldSimple><w:fldSimple w:instr="NUMPAGES"><w:r><w:t>99</w:t></w:r></w:fldSimple><w:r><w:rPr><w:i/></w:rPr><w:t>')));
  return createStoredZipArchive(Object.fromEntries(parts));
}
for (const route of ["file", "command"] as const) it(`preserves mixed stories through ${route} with bounded output and cleanup`, async () => {
  const fs = createMemoryFuseFileSystem(), source = mixedInput();
  let chunks = 0;
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "publish") return async (parent: Parameters<NonNullable<typeof fs.publish>>[0], name: Uint8Array, stream: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof fs.publish>>[3]) =>
      target.publish!(parent, name, (async function* () {for await (const bytes of stream) {chunks++; assert.ok(bytes.length <= 16384); yield bytes;}})(), options);
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  try {
    await writeFuseFile(fs, "/source.docx", source); await writeFuseFile(fs, "/source.odt", encode("previous"));
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem, stdout, stderr}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs: filesystem, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
    });
    assert.equal(result.exitCode, 0); assert.ok(chunks);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), source);
    const output = await readFuseFile(fs, "/source.odt");
    inspect(output, mixed, mixedBefore, mixedAfter, ["151%", "18pt", "20pt", "100%"]);
    const styles = [...elements(parseXml(decode(readZipArchiveEntries(output).get("styles.xml")), {retainContent: true}))];
    for (const kind of ["header", "footer"]) {
      const story = [...elements(styles.find(node => node.localName === kind)!)];
      assert.equal(story.filter(node => node.localName === "page-number").length, 1);
      assert.equal(story.filter(node => node.localName === "page-count").length, 1);
      for (const [value, property] of [["Bold", "font-weight"], ["Tail", "font-style"]]) {
        const span = story.find(node => node.localName === "span" && text(node).includes(value!));
        assert.ok(span);
        const style = styles.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"));
        assert.ok(style);
        assert.equal(attr(style.children.find(node => node.localName === "text-properties")!, property!), value === "Bold" ? "bold" : "italic");
      }
    }
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});

for (const mode of ["input limit", "output limit", "cancel", "storage", "cancel storage"] as const) it(`preserves story source and existing output on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const source = mixedInput(), sentinel = encode("previous");
  const scratch = new Set<unknown>();
  let opened = 0, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('fo:line-height="151%"')) {
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/source.docx", source); await writeFuseFile(fs, "/source.odt", sentinel);
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "createAnonymous") return async (...args: Parameters<NonNullable<typeof fs.createAnonymous>>) => {
        const entry = await target.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;
      };
      if (key === "release") return async (...args: Parameters<typeof fs.release>) => {scratch.delete(args[1]); return target.release(...args);};
      if (key === "read") return async (...args: Parameters<typeof fs.read>) => {assert.ok(args[3] <= 16384); return target.read(...args);};
      if (key === "write") return async (...args: Parameters<NonNullable<typeof fs.write>>) => {assert.ok(args[3].length <= 16384); return target.write!(...args);};
      if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {controller.abort(failure); return target.publish!(...args);};
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    }});
    const pending = runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}
    });
    if (mode === "storage") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);
    } else await assert.rejects(async () => await pending, error => mode === "cancel" || mode === "cancel storage" ? error === failure : error instanceof RangeError);
    if (mode !== "input limit") assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), sentinel);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});
