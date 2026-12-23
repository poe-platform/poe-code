import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./rtf-paragraph-styles-cases.json" with {type: "json"};
import inheritedBold from "./rtf-inherited-bold-cases.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
for (const route of ["sync", "file"] as const) for (const sample of inheritedBold.cases)
it(`matches recorded RTF inherited bold paint: ${sample.name} (${route})`, async () => {
  assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.inputSHA256);
  const pdf = PdfDocument.load(await convert(sample.rtf, "pdf", route));
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
  // The no-reset controls have a separate default-size difference; compare faces.
  assert.deepEqual(glyphs.map(g => [g.unicode, g.fontName.split("+").at(-1)!.replace("-Regular", "")]),
    sample.spans.flatMap(s => [...s.text].filter(c => c.trim()).map(c => [c, s.font])));
  if (sample.name.endsWith("child-font-fixed")) assert.ok(glyphs.every(g => g.fontSize === sample.spans[0]!.size));
});
for (const route of ["command", "async"] as const) it(`exposes inherited bold PDF paint through ${route}`, async () => {
  const sample = inheritedBold.cases.find(c => c.name === "docx-child-font-fixed")!;
  const glyphs = PdfDocument.load(await convert(sample.rtf, "pdf", route)).getPage(0).evaluateDisplayList().glyphs;
  assert.ok(glyphs.filter(g => g.unicode.trim()).slice(0, 15).every(g => g.fontName.endsWith("Carlito-Bold")));
});
for (const route of ["sync", "file"] as const) it(`bounds paragraph ancestry and scopes inherited bold (${route})`, async () => {
  const sample = inheritedBold.cases.find(c => c.name === "docx-child-font-fixed")!;
  for (const [replacement, expected] of [
    [String.raw`A{\b0 B}C\b0 D\b E`, [true, false, true, false, true]],
    [String.raw`A{\s0 B}C\pard D`, [true, false, true, false]],
    [String.raw`A\plain B\b C`, [true, false, true]],
  ] as const) {
    const source = sample.rtf.replace("First paragraph.", replacement).replace("Second visible.", "Z");
    const glyphs = PdfDocument.load(await convert(source, "pdf", route)).getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
    assert.equal(glyphs.map(g => g.unicode).join(""), expected.length === 5 ? "ABCDEZ" : expected.length === 4 ? "ABCDZ" : "ABCZ");
    assert.deepEqual(glyphs.map(g => g.fontName.endsWith("-Bold")), [...expected, false]);
  }
  for (const [parent, definitions, expected] of [
    ["7", String.raw`{\s7\sbasedon2 Audit Grandchild;}`, true],
    ["7", String.raw`{\s7\sbasedon2\b0 Audit Regular;}`, false],
    ["2147483647", String.raw`{\s2147483647\b Audit Sparse;}`, true],
    ["4", "", false],
    ["7", String.raw`{\s7\sbasedon4 Audit Cycle;}`, false],
    ["7", "", false],
  ] as const) {
    const source = sample.rtf.replace(String.raw`{\s4\sbasedon2`, `${definitions}{\\s4\\sbasedon${parent}`);
    const glyphs = PdfDocument.load(await convert(source, "pdf", route)).getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
    assert.deepEqual(glyphs.map(g => g.fontName.endsWith("-Bold")), [...Array<boolean>(15).fill(expected), ...Array<boolean>(14).fill(false)], `${parent}: ${definitions}`);
  }
});

for (const route of ["sync", "file"] as const) it(`keeps body style inheritance out of header and footer defaults (${route})`, async () => {
  const sample = inheritedBold.cases.find(c => c.name === "docx-child-font-fixed")!;
  const source = sample.rtf.replace(String.raw`\s4 First`, String.raw`\s4{\header H\par}{\footer Z\par}First`);
  const glyphs = PdfDocument.load(await convert(source, "pdf", route)).getPage(0).evaluateDisplayList().glyphs;
  assert.ok(glyphs.find(g => g.unicode === "F")!.fontName.endsWith("-Bold"));
  assert.equal(glyphs.find(g => g.unicode === "H")!.fontName, "Times-Roman");
  assert.equal(glyphs.find(g => g.unicode === "Z")!.fontName, "Times-Roman");
});

it("keeps inherited bold definitions local to each retained input", async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  const sample = inheritedBold.cases.find(c => c.name === "docx-child-font-fixed")!;
  await writeFuseFile(fs, "/first.rtf", encode(sample.rtf));
  await writeFuseFile(fs, "/second.rtf", encode(sample.rtf.replace(String.raw`\s2\sbasedon0\snext0\b`, String.raw`\s2\sbasedon0\snext0`)));
  const result = await runSofficeFileCli(["--convert-to", "pdf", "/first.rtf", "/second.rtf"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
  assert.equal(result.exitCode, 0);
  for (const name of ["first", "second"]) {
    const glyphs = PdfDocument.load(await readFuseFile(fs, `/${name}.pdf`)).getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
    assert.deepEqual(glyphs.map(g => g.fontName.endsWith("-Bold")), [...Array<boolean>(15).fill(name === "first"), ...Array<boolean>(14).fill(false)]);
  }
});
async function convert(source: string, format: string, route: "sync" | "async" | "command" | "file") {
  const input = encode(source), original = input.slice(), args = ["--convert-to", format, "/input.rtf"];
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.rtf", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.rtf"), original);
    return files.get(`/input.${format}`)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), [`input.${format}`, "input.rtf"].sort());
    return await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(bytes: Uint8Array, format: string) {
  const parts = readZipArchiveEntries(bytes), docx = format === "docx";
  assert.ok(parts.has(docx ? "word/styles.xml" : "styles.xml"), "named style catalogue");
  const styles = parseXml(decode(parts.get(docx ? "word/styles.xml" : "styles.xml")), {retainContent: true});
  const document = parseXml(decode(parts.get(docx ? "word/document.xml" : "content.xml")), {retainContent: true});
  const nodes = [...elements(styles)].filter(n => n.name === (docx ? "w:style" : "style:style"));
  const childVal = (node: XmlElement, name: string) => attr(node.children.find(n => n.name === name), "w:val");
  const names = new Map(nodes.map(n => [attr(n, docx ? "w:styleId" : "style:name"), docx ? childVal(n, "w:name") : attr(n, "style:display-name") ?? attr(n, "style:name")]));
  names.set("Standard", "Normal");
  const definitions = nodes.flatMap(n => {
    const name = names.get(attr(n, docx ? "w:styleId" : "style:name"));
    if (!name?.startsWith("Audit")) return [];
    const basedOn = names.get(docx ? childVal(n, "w:basedOn") : attr(n, "style:parent-style-name"));
    const next = names.get(docx ? childVal(n, "w:next") : attr(n, "style:next-style-name"));
    const boldNode = [...elements(n)].find(n => n.name === "w:b");
    const bold = docx ? boldNode ? !["0", "false"].includes(attr(boldNode, "w:val") ?? "true") : undefined : attr(n.children.find(n => n.name === "style:text-properties"), "fo:font-weight");
    const alignment = docx ? attr([...elements(n)].find(n => n.name === "w:jc"), "w:val") : attr(n.children.find(n => n.name === "style:paragraph-properties"), "fo:text-align");
    return [{name, ...(basedOn ? {basedOn} : {}), ...(next ? {next} : {}), ...(bold !== undefined ? {bold: docx ? bold : bold === "bold"} : {}), ...(alignment ? {alignment: alignment === "start" ? "left" : alignment === "justify" ? "both" : alignment} : {})}];
  });
  const automatic = new Map([...elements(document)].filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
  const paragraphs = [...elements(document)].filter(n => n.name === (docx ? "w:p" : "text:p")).map(n => {
    let style = docx ? attr([...elements(n)].find(n => n.name === "w:pStyle"), "w:val") : attr(n, "text:style-name");
    const seen = new Set<string | undefined>();
    while (automatic.has(style) && !seen.has(style)) {seen.add(style); style = attr(automatic.get(style), "style:parent-style-name");}
    const text = (node: XmlElement): string => node.name === "text:s" ? " ".repeat(Number(attr(node, "text:c") ?? 1)) : node.content.map(c => c.kind === "element" ? text(c) : c.kind === "text" && (!docx || node.name === "w:t") ? c.text : "").join("");
    return {text: text(n), style: names.get(style) ?? "Normal"};
  });
  if (docx) {
    assert.ok(decode(parts.get("[Content_Types].xml")).includes('PartName="/word/styles.xml"'));
    assert.ok(decode(parts.get("word/_rels/document.xml.rels")).includes('Target="styles.xml"'));
  } else assert.equal(styles.children.at(-1)?.name, "office:master-styles", "Writer finalizes named style links at master-styles end");
  return {definitions, paragraphs};
}

// Recorded WASM output: compare editable metadata, independent of style IDs.
for (const sample of reference.cases) for (const route of (sample.format === "docx" ? ["sync", "file"] : ["async"]) as readonly ("sync" | "async" | "file")[])
it(`preserves named RTF paragraph styles: ${sample.name} to ${sample.format} (${route})`, async () => {
  assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.inputSHA256);
  assert.deepEqual(inspect(await convert(sample.rtf, sample.format, route), sample.format), {definitions: sample.definitions, paragraphs: sample.paragraphs});
});
for (const route of ["command", "async"] as const) it(`exposes named paragraph styles through ${route}`, async () => {
  const sample = reference.cases.find(c => c.name === "named" && c.format === "docx")!;
  assert.deepEqual(inspect(await convert(sample.rtf, "docx", route), "docx"), {definitions: sample.definitions, paragraphs: sample.paragraphs});
});
for (const route of ["sync", "file"] as const) it(`leaves named RTF style PDF paint unchanged (${route})`, async () => {
  const sample = reference.cases.find(c => c.name === "named" && c.format === "docx")!;
  const plain = sample.rtf.replace(String.raw`\s1 First`, "First");
  const display = (bytes: Uint8Array) => PdfDocument.load(bytes).getPage(0).evaluateDisplayList();
  assert.deepEqual(display(await convert(sample.rtf, "pdf", route)), display(await convert(plain, "pdf", route)));
});

for (const format of ["docx", "odt"] as const) for (const route of (format === "docx" ? ["sync", "file"] as const : ["async"] as const))
it(`preserves direct regular and left overrides, with inherited child bindings (${format}, ${route})`, async () => {
  for (const [name, bold, alignment] of [["bold", false, "left"], ["bold-direct", true, "left"], ["centered", false, "left"], ["centered-direct", false, "center"], ["child-font-fixed", true, "left"], ["child-b0", false, "left"]] as const) {
    const sample = reference.cases.find(c => c.name === (name === "child-b0" ? "child-font-fixed" : name) && c.format === format)!;
    const parts = readZipArchiveEntries(await convert(name === "child-b0" ? sample.rtf.replace(String.raw`\s4 First`, String.raw`\s4\b0 First`) : sample.rtf, format, route));
    const document = parseXml(decode(parts.get(format === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true});
    const styles = parseXml(decode(parts.get(format === "docx" ? "word/styles.xml" : "styles.xml")), {retainContent: true});
    const styleNodes = [...elements(document), ...elements(styles)].filter(n => n.name === "w:style" || n.name === "style:style");
    const definitions = new Map(styleNodes.map(n => [attr(n, format === "docx" ? "w:styleId" : "style:name"), n]));
    const property = (node: XmlElement | undefined, name: "bold" | "alignment"): string | undefined => {
      if (!node) return;
      if (format === "docx") return attr(node.children.find(n => n.name === (name === "bold" ? "w:rPr" : "w:pPr"))?.children.find(n => n.name === (name === "bold" ? "w:b" : "w:jc")), "w:val");
      return attr(node.children.find(n => n.name === (name === "bold" ? "style:text-properties" : "style:paragraph-properties")), name === "bold" ? "fo:font-weight" : "fo:text-align");
    };
    const inherited = (id: string | undefined, name: "bold" | "alignment", seen = new Set<string | undefined>()): string | undefined => {
      if (seen.has(id)) return;
      seen.add(id);
      const node = definitions.get(id);
      return property(node, name) ?? inherited(format === "docx" ? attr(node?.children.find(n => n.name === "w:basedOn"), "w:val") : attr(node, "style:parent-style-name"), name, seen);
    };
    const p = [...elements(document)].find(n => n.name === (format === "docx" ? "w:p" : "text:p"))!;
    const id = format === "docx" ? attr(p.children.find(n => n.name === "w:pPr")?.children.find(n => n.name === "w:pStyle"), "w:val") : attr(p, "text:style-name");
    assert.equal(property(p, "alignment") ?? inherited(id, "alignment") ?? "left", alignment, name);
    const walk = (node: XmlElement, inheritedBold: boolean): void => {
      const direct = property(node, "bold") ?? (format === "odt" ? inherited(attr(node, "text:style-name"), "bold") : undefined);
      const b = direct === undefined ? inheritedBold : ["bold", "1", "true"].includes(direct);
      // Empty w:b is true.
      const effective = format === "docx" && node.children.some(n => n.name === "w:rPr" && n.children.some(n => n.name === "w:b" && attr(n, "w:val") === undefined)) ? true : b;
      for (const child of node.content) {
        if (child.kind === "element") walk(child, effective);
        else if (child.kind === "text" && child.text.trim() && (format === "odt" || node.name === "w:t")) assert.equal(effective, bold, `${name}: ${child.text}`);
      }
    };
    walk(p, ["bold", "1", "true"].includes(inherited(id, "bold") ?? "false"));
  }
});

for (const route of ["sync", "file"] as const) it(`retains escaped names and scoped paragraph selection, excluding character styles (${route})`, async () => {
  const source = String.raw`{\rtf1\ansi{\stylesheet{\s0 Normal;}{\s1\sbasedon0 Audit \u937? \'e9 & "quoted";}{\s2\sbasedon0 Audit Other;}{\*\cs9 Ignored Character;}}{\s1 First\par}\s2 Second\par\pard Third\par}`;
  const actual = inspect(await convert(source, "docx", route), "docx");
  assert.deepEqual(actual.definitions, [{name: 'Audit Ω é & "quoted"', basedOn: "Normal"}, {name: "Audit Other", basedOn: "Normal"}]);
  assert.deepEqual(actual.paragraphs, [{text: "First", style: 'Audit Ω é & "quoted"'}, {text: "Second", style: "Audit Other"}, {text: "Third", style: "Normal"}]);
});

it("retains unused catalogues without leaking style definitions across files", async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  const definitions = Array.from({length: 160}, (_, i) => `{\\s${i + 1}\\sbasedon0\\snext0 Audit ${i + 1};}`).join("");
  const source = `{\\rtf1{\\stylesheet{\\s0 Normal;}${definitions}}\\s160 First\\par}`;
  await writeFuseFile(fs, "/first.rtf", encode(source));
  await writeFuseFile(fs, "/second.rtf", encode(String.raw`{\rtf1{\stylesheet{\s0 Normal;}{\s160 Audit Replacement;}}\s160 Second\par}`));
  const result = await runSofficeFileCli(["--convert-to", "docx", "/first.rtf", "/second.rtf"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
  assert.equal(result.exitCode, 0);
  const first = inspect(await readFuseFile(fs, "/first.docx"), "docx"), second = inspect(await readFuseFile(fs, "/second.docx"), "docx");
  assert.equal(first.definitions.length, 160);
  assert.deepEqual(first.paragraphs, [{text: "First", style: "Audit 160"}]);
  assert.deepEqual(second.definitions, [{name: "Audit Replacement"}]);
  assert.deepEqual(second.paragraphs, [{text: "Second", style: "Audit Replacement"}]);
});

for (const mode of ["name limit", "input limit", "output limit", "publish", "cancel"] as const) it(`keeps named style exports atomic and cleans retained storage on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  t.after(() => fs.destroy());
  const sample = reference.cases.find(c => c.name === "named" && c.format === "docx")!;
  const input = encode(mode === "name limit" ? sample.rtf.replace("Audit Plain", "A".repeat(1025)) : sample.rtf), saved = encode("previous document");
  await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", saved);
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async read(...args: Parameters<typeof fs.read>) {assert.ok(args[3] <= 16384); return fs.read(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {
      if (mode === "publish") throw new Error(mode);
      if (mode === "cancel") controller.abort();
      return fs.publish!(...args);
    }
  };
  const run = () => runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem: backing, stdout: {async write() {}}, stderr: {async write() {}}, signal: controller.signal,
    limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}});
  if (mode === "name limit") assert.notEqual((await run()).exitCode, 0);
  else await assert.rejects(run);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), saved);
  assert.equal(scratch.size, 0);
});

for (const route of ["sync", "file"] as const) it(`keeps direct default font, size and kerning over a named DOCX style (${route})`, async () => {
  const source = String.raw`{\rtf1\deff0{\fonttbl{\f0 Calibri;}{\f1 Times New Roman;}}{\stylesheet{\s0 Normal;}{\s1\sbasedon0\f1\fs32\kerning0 Audit Large;}}\s1\f0\fs22\kerning1 First\par}`;
  const doc = parseXml(decode(readZipArchiveEntries(await convert(source, "docx", route)).get("word/document.xml")));
  const run = [...elements(doc)].find(n => n.name === "w:rPr")!;
  assert.equal(attr(run.children.find(n => n.name === "w:rFonts"), "w:ascii"), "Calibri");
  assert.equal(attr(run.children.find(n => n.name === "w:sz"), "w:val"), "22");
  assert.equal(attr(run.children.find(n => n.name === "w:kern"), "w:val"), "2");
});

for (const format of ["docx", "odt"] as const) it(`retains the named style on an empty ${format} paragraph`, async () => {
  const source = String.raw`{\rtf1{\stylesheet{\s0 Normal;}{\s1\sbasedon0\b Audit Empty;}}\s1\plain\par\pard After\par}`;
  const bytes = await convert(source, format, format === "docx" ? "file" : "async");
  assert.deepEqual(inspect(bytes, format).paragraphs, [{text: "", style: "Audit Empty"}, {text: "After", style: "Normal"}]);
  for (const part of readZipArchiveEntries(bytes).values()) {
    const xml = decode(part);
    if (!xml.startsWith("<")) continue;
    for (const node of elements(parseXml(xml))) if (node.name === "style:style") assert.ok(node.children.filter(n => n.name === "style:text-properties").length <= 1);
  }
});
