import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./rtf-character-styles-cases.json" with {type: "json"};
import paint from "./rtf-character-bold-cases.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
for (const route of ["sync", "file"] as const) for (const recorded of paint.cases)
it(`matches recorded character style bold paint: ${recorded.name} (${route})`, async () => {
  const sample = reference.cases.find(c => c.name === recorded.name)!;
  assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), recorded.inputSHA256);
  const pdf = PdfDocument.load(await convert(sample.rtf, "pdf", route));
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
  assert.deepEqual(glyphs.flatMap(g => [...g.unicode].map(c => [c, g.fontName.endsWith("-Bold")])),
    recorded.spans.flatMap(s => [...s.text].filter(c => c.trim()).map(c => [c, s.font.endsWith("-Bold")])));
  // The Times-12 cohort isolates weight; the Calibri cohort has a separate
  // recorded default font/size change on child styles outside this fix.
  if (sample.format === "odt") assert.deepEqual(glyphs.map(g => [g.fontName.split("+").at(-1)!.replace("-Regular", ""), g.fontSize]),
    recorded.spans.flatMap(s => [...s.text].filter(c => c.trim()).map(() => [s.font.replace("-Regular", ""), s.size])));
});
for (const route of ["command", "async"] as const) it(`exposes character inherited bold PDF through ${route}`, async () => {
  const sample = reference.cases.find(c => c.name === "odt-child")!;
  const glyphs = PdfDocument.load(await convert(sample.rtf, "pdf", route)).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.filter(g => g.fontName.endsWith("-Bold")).map(g => g.unicode).join(""), "named");
});
for (const route of ["sync", "file"] as const) it(`scopes inherited character bold and bounds ancestry (${route})`, async () => {
  const sample = reference.cases.find(c => c.name === "odt-child")!;
  for (const [body, expected] of [
    [String.raw`{\cs3 A{\b0 B}C\b0 D\b E}F`, [true, false, true, false, true, false]],
    [String.raw`{\cs3 A{\cs1 B}C\plain D}E`, [true, false, true, false, false]],
    [String.raw`{\cs3 A{\cs2 B}C}D`, [true, false, true, false]],
  ] as const) {
    const source = sample.rtf.replace("Before {\\cs3 named} after.", body);
    const glyphs = PdfDocument.load(await convert(source, "pdf", route)).getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
    assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEF".slice(0, expected.length) + "Secondvisible.");
    assert.deepEqual(glyphs.map(g => g.fontName.endsWith("-Bold")), [...expected, ...Array<boolean>(14).fill(false)]);
    assert.deepEqual(weights(await convert(source, "docx", route), "docx"), [...expected, ...Array<boolean>(15).fill(false)]);
  }
  for (const [parent, definitions, expected] of [
    ["7", String.raw`{\*\cs7\sbasedon2 Audit Grandchild;}`, true],
    ["7", String.raw`{\*\cs7\sbasedon2\b0 Audit Regular;}`, false],
    ["2147483647", String.raw`{\*\cs2147483647\b Audit Sparse;}`, true],
    ["3", "", false],
    ["7", String.raw`{\*\cs7\sbasedon3 Audit Cycle;}`, false],
    ["7", "", false],
    ["7", String.raw`{\s7\b Paragraph Only;}`, false],
  ] as const) {
    const source = sample.rtf.replace(String.raw`{\*\cs3\additive\sbasedon2`, `${definitions}{\\*\\cs3\\additive\\sbasedon${parent}`);
    const glyphs = PdfDocument.load(await convert(source, "pdf", route)).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.filter(g => g.fontName.endsWith("-Bold")).map(g => g.unicode).join(""), expected ? "named" : "");
  }
});
for (const route of ["sync", "file"] as const) it(`restores character inheritance after header and footer defaults (${route})`, async () => {
  const sample = reference.cases.find(c => c.name === "odt-child")!;
  const source = sample.rtf.replace(String.raw`\cs3 named`, String.raw`\cs3{\header H\par}{\footer Z\par}named`);
  const glyphs = PdfDocument.load(await convert(source, "pdf", route)).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.filter(g => g.fontName.endsWith("-Bold")).map(g => g.unicode).join(""), "named");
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
  const nodes = [...elements(styles)].filter(n => n.name === (docx ? "w:style" : "style:style") && attr(n, docx ? "w:type" : "style:family") === (docx ? "character" : "text"));
  const childVal = (node: XmlElement, name: string) => attr(node.children.find(n => n.name === name), "w:val");
  const names = new Map(nodes.map(n => [attr(n, docx ? "w:styleId" : "style:name"), docx ? childVal(n, "w:name") : attr(n, "style:display-name") ?? attr(n, "style:name")]));
  names.set("Standard", "Normal");
  const definitions = nodes.flatMap(n => {
    const name = names.get(attr(n, docx ? "w:styleId" : "style:name"));
    if (!name?.startsWith("Audit")) return [];
    const basedOn = names.get(docx ? childVal(n, "w:basedOn") : attr(n, "style:parent-style-name"));
    const boldNode = [...elements(n)].find(n => n.name === "w:b");
    const bold = docx ? boldNode ? !["0", "false"].includes(attr(boldNode, "w:val") ?? "true") : undefined : attr(n.children.find(n => n.name === "style:text-properties"), "fo:font-weight");
    return [{name, ...(basedOn ? {basedOn} : {}), ...(bold !== undefined ? {bold: docx ? bold : bold === "bold"} : {})}];
  });
  const automatic = new Map([...elements(document)].filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
  const text = (node: XmlElement): string => node.name === "text:s" ? " ".repeat(Number(attr(node, "text:c") ?? 1)) : node.content.map(c => c.kind === "element" ? text(c) : c.kind === "text" && (!docx || node.name === "w:t") ? c.text : "").join("");
  const paragraphs = [...elements(document)].filter(n => n.name === (docx ? "w:p" : "text:p")).map(n => {
    const styles: (string | null)[] = [];
    const walk = (node: XmlElement, selected: string | null): void => {
      let id = docx ? attr(node.children.find(n => n.name === "w:rPr")?.children.find(n => n.name === "w:rStyle"), "w:val") : attr(node, "text:style-name");
      const seen = new Set<string | undefined>();
      while (automatic.has(id) && !seen.has(id)) {seen.add(id); id = attr(automatic.get(id), "style:parent-style-name");}
      if (id && names.has(id)) selected = names.get(id)!;
      if (node.name === "text:s") styles.push(...Array<string | null>(Number(attr(node, "text:c") ?? 1)).fill(selected));
      else for (const child of node.content) {
        if (child.kind === "element") walk(child, selected);
        else if (child.kind === "text" && (!docx || node.name === "w:t")) styles.push(...Array<string | null>(child.text.length).fill(selected));
      }
    };
    walk(n, null);
    return {text: text(n), styles};
  }).filter(p => p.text);
  if (docx) {
    assert.ok(decode(parts.get("[Content_Types].xml")).includes('PartName="/word/styles.xml"'));
    assert.ok(decode(parts.get("word/_rels/document.xml.rels")).includes('Target="styles.xml"'));
  } else assert.equal(styles.children.at(-1)?.name, "office:master-styles", "Writer finalizes named style links at master-styles end");
  return {definitions, paragraphs};
}

// Compact recorded WASM character catalogues and per-character ownership.
for (const sample of reference.cases) for (const route of (sample.format === "docx" ? ["sync", "file"] : ["async"]) as readonly ("sync" | "async" | "file")[])
it(`preserves named RTF character styles: ${sample.name} (${route})`, async () => {
  assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.inputSHA256);
  const output = await convert(sample.rtf, sample.format, route);
  assert.deepEqual(inspect(output, sample.format), {definitions: sample.definitions, paragraphs: sample.paragraphs});
  const boldLength = sample.name.endsWith("bold-explicit") || sample.name.endsWith("-child") ? 5 : sample.name.endsWith("-reset") ? 2 : 0;
  const expected = sample.paragraphs.flatMap(p => [...p.text].map((_, i) => p.text.startsWith("Before") && i >= 7 && i < 7 + boldLength));
  assert.deepEqual(weights(output, sample.format), expected);
});
for (const route of ["command", "async"] as const) it(`exposes named character styles through ${route}`, async () => {
  const sample = reference.cases.find(c => c.name === "docx-named")!;
  assert.deepEqual(inspect(await convert(sample.rtf, "docx", route), "docx"), {definitions: sample.definitions, paragraphs: sample.paragraphs});
});
for (const route of ["sync", "file"] as const) it(`leaves named RTF character style paint unchanged (${route})`, async () => {
  const sample = reference.cases.find(c => c.name === "docx-named")!;
  const plain = sample.rtf.replace(String.raw`\cs1 named`, "named");
  const display = (bytes: Uint8Array) => PdfDocument.load(bytes).getPage(0).evaluateDisplayList();
  assert.deepEqual(display(await convert(sample.rtf, "pdf", route)), display(await convert(plain, "pdf", route)));
});

function weights(bytes: Uint8Array, format: string): boolean[] {
  const parts = readZipArchiveEntries(bytes), docx = format === "docx";
  const document = parseXml(decode(parts.get(docx ? "word/document.xml" : "content.xml")), {retainContent: true});
  const catalogue = parseXml(decode(parts.get(docx ? "word/styles.xml" : "styles.xml")), {retainContent: true});
  const styles = new Map([...elements(catalogue), ...elements(document)].filter(n => n.name === (docx ? "w:style" : "style:style")).map(n => [attr(n, docx ? "w:styleId" : "style:name"), n]));
  const direct = (n: XmlElement): boolean | undefined => {
    const p = n.children.find(n => n.name === (docx ? "w:rPr" : "style:text-properties"));
    const b = p?.children.find(n => n.name === "w:b");
    return docx ? b ? !["false", "0"].includes(attr(b, "w:val") ?? "true") : undefined : attr(p, "fo:font-weight") === undefined ? undefined : attr(p, "fo:font-weight") === "bold";
  };
  const inherited = (id: string | undefined, seen = new Set<string | undefined>()): boolean | undefined => {
    if (seen.has(id)) return;
    seen.add(id);
    const n = styles.get(id);
    return n && (direct(n) ?? inherited(docx ? attr(n.children.find(n => n.name === "w:basedOn"), "w:val") : attr(n, "style:parent-style-name"), seen));
  };
  const result: boolean[] = [];
  const walk = (n: XmlElement, parent = false): void => {
    const id = docx ? attr(n.children.find(n => n.name === "w:rPr")?.children.find(n => n.name === "w:rStyle"), "w:val") ?? attr(n.children.find(n => n.name === "w:pPr")?.children.find(n => n.name === "w:pStyle"), "w:val") : attr(n, "text:style-name");
    const bold = direct(n) ?? inherited(id) ?? parent;
    if (n.name === "text:s") result.push(...Array<boolean>(Number(attr(n, "text:c") ?? 1)).fill(bold));
    else for (const c of n.content) {
      if (c.kind === "element") walk(c, bold);
      else if (c.kind === "text" && (!docx || n.name === "w:t")) result.push(...Array<boolean>(c.text.length).fill(bold));
    }
  };
  for (const paragraph of [...elements(document)].filter(n => n.name === (docx ? "w:p" : "text:p"))) walk(paragraph);
  return result;
}
for (const format of ["docx", "odt"]) for (const route of (format === "docx" ? ["sync", "file"] as const : ["async"] as const))
it(`restores character selection across groups and PLAIN (${format}, ${route})`, async () => {
  const sample = reference.cases.find(c => c.name === `${format}-named`)!;
  const source = sample.rtf.replace("Before {\\cs1 named} after.", String.raw`{\cs1 A{\cs2\b B}C\plain D}E`);
  const actual = inspect(await convert(source, format, route), format);
  assert.deepEqual(actual.paragraphs[0], {text: "ABCDE", styles: ["Audit Char", "Audit Strong", "Audit Char", null, null]});
  assert.deepEqual(weights(await convert(source, format, route), format).slice(0, 5), [false, true, false, false, false]);
});

for (const format of ["docx", "pdf"]) for (const mode of (format === "pdf" ? ["input limit", "output limit", "publish", "cancel"] : ["name limit", "input limit", "output limit", "publish", "cancel"])) it(`keeps character style ${format} exports atomic and cleans retained storage on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  t.after(() => fs.destroy());
  const sample = reference.cases.find(c => c.name === "docx-child")!;
  const input = encode(mode === "name limit" ? sample.rtf.replace("Audit Char", "A".repeat(1025)) : sample.rtf), saved = encode("previous document");
  await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, `/input.${format}`, saved);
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
  const run = () => runSofficeFileCli(["--convert-to", format, "/input.rtf"], {filesystem: backing, stdout: {async write() {}}, stderr: {async write() {}}, signal: controller.signal,
    limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}});
  if (mode === "name limit") assert.notEqual((await run()).exitCode, 0);
  else await assert.rejects(run);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(fs, `/input.${format}`), saved);
  assert.equal(scratch.size, 0);
});

for (const route of ["sync", "file"] as const) it(`keeps character and paragraph style IDs separate, including escaped names (${route})`, async () => {
  const source = String.raw`{\rtf1\ansi{\stylesheet{\s0 Normal;}{\s1\b Paragraph;}{\*\cs1 Audit \u937? \'e9 & "quoted";}{\*\cs2147483647\sbasedon1 Audit Sparse;}}\s1 A{\cs2147483647 B}C\par}`;
  const actual = inspect(await convert(source, "docx", route), "docx");
  assert.deepEqual(actual.definitions, [{name: 'Audit Ω é & "quoted"'}, {name: "Audit Sparse", basedOn: 'Audit Ω é & "quoted"'}]);
  assert.deepEqual(actual.paragraphs, [{text: "ABC", styles: [null, "Audit Sparse", null]}]);
});
it("keeps retained character definitions and assignments local to each input", async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  const sample = reference.cases.find(c => c.name === "docx-named")!;
  for (const name of ["first", "second"]) await writeFuseFile(fs, `/${name}.rtf`, encode(name === "first" ? sample.rtf : sample.rtf.replace("Audit Char", "Audit Replacement")));
  const result = await runSofficeFileCli(["--convert-to", "docx", "/first.rtf", "/second.rtf"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
  assert.equal(result.exitCode, 0);
  for (const name of ["first", "second"]) {
    const actual = inspect(await readFuseFile(fs, `/${name}.docx`), "docx");
    assert.equal(actual.definitions[0]!.name, name === "first" ? "Audit Char" : "Audit Replacement");
    assert.equal(actual.paragraphs[0]!.styles[7], name === "first" ? "Audit Char" : "Audit Replacement");
  }
});
for (const route of ["command", "file"] as const) it(`exposes ODT character style ranges through ${route}`, async () => {
  const sample = reference.cases.find(c => c.name === "odt-reset")!;
  assert.deepEqual(inspect(await convert(sample.rtf, "odt", route), "odt"), {definitions: sample.definitions, paragraphs: sample.paragraphs});
});
