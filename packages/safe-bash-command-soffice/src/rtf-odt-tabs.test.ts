import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-odt-tabs.json" with {type: "json"};

// Recorded Matbee converter 2.7.2 WASM. All 33 ODT references, including
// the styled TAB, reread exactly like the source; no live oracle in tests.
const encode = (text: string) => new TextEncoder().encode(text);
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspectXml(xml: string, stylesXml: string) {
  const root = parseXml(xml, {retainContent: true}), nodes = [...elements(root)], stylesRoot = parseXml(stylesXml);
  const styles = new Map([...elements(stylesRoot), ...nodes].filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
  const fonts = new Map(nodes.filter(n => n.name === "style:font-face").map(n => [attr(n, "style:name"), attr(n, "svg:font-family")]));
  const read = (node: XmlElement, inherited: Record<string, string> = {}): {text: string; kind: string; properties: Record<string, string>}[] => {
    const properties = {...inherited}, style = styles.get(attr(node, "text:style-name"));
    for (const a of style?.children.find(n => n.name === "style:text-properties")?.attributes ?? []) properties[a.name] = a.value;
    if (node.name === "draw:frame") return [];
    const token = (text: string, kind = "text") => {
      const authored = {...properties};
      if (authored["style:font-name"] !== undefined) {
        assert.ok(fonts.has(authored["style:font-name"]), "physical font reference is declared");
        if (authored["fo:font-family"] !== undefined) assert.equal(fonts.get(authored["style:font-name"]), authored["fo:font-family"]);
        delete authored["style:font-name"];
      }
      for (const [name, value] of [["style:font-family-complex", "Noto Sans"], ["style:font-size-complex", "12pt"], ["style:font-style-complex", "normal"]]) {
        if (authored[name!] === undefined) continue;
        assert.equal(authored[name!], value);
        delete authored[name!];
      }
      return {text, kind, properties: authored};
    };
    if (node.name === "text:tab") return [token("\t", "tab")];
    if (node.name === "text:line-break") return [token("\n", "line-break")];
    if (node.name === "text:s") return Array.from({length: Number(attr(node, "text:c") ?? 1)}, () => token(" "));
    return node.content.flatMap(c => c.kind === "element" ? read(c, properties) : c.kind === "text" ? [...c.text].map(text => token(text)) : []);
  };
  return {root, stylesRoot, nodes, paragraphs: nodes.filter(n => n.name === "text:p").map(n => ({characters: read(n), properties: styles.get(attr(n, "text:style-name"))?.children.find(p => p.name === "style:paragraph-properties")?.attributes ?? []}))};
}
function tabStyle(p: Record<string, string>, reference = false) {
  const fo = reference ? "{urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0}" : "fo:", st = reference ? "{urn:oasis:names:tc:opendocument:xmlns:style:1.0}" : "style:";
  return [p[reference ? st + "font-name" : fo + "font-family"], p[fo + "font-size"], p[fo + "color"] ?? "auto", p[st + "letter-kerning"], p[fo + "font-weight"] ?? "normal", p[fo + "font-style"] ?? "normal", p[st + "text-underline-style"] ?? "none", p[st + "text-line-through-style"] ?? "none"];
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

for (const sample of recorded.records) it(`preserves recorded native ODT body tabs: ${sample.name}`, async () => {
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]);
  assert.equal(hash(input), sample.inputSHA256);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  assert.deepEqual(files.get("/input.rtf"), input);
  const bytes = files.get("/input.odt")!, parts = readZipArchiveEntries(bytes), before = inspectXml(sample.before.xml, sample.before.stylesXml);
  const actual = inspectXml(new TextDecoder().decode(parts.get("content.xml")), new TextDecoder().decode(parts.get("styles.xml")));
  assert.deepEqual(actual.paragraphs.map(p => p.characters.map(c => c.text).join("")), sample.expectedParagraphs);
  assert.equal([...elements(before.stylesRoot)].filter(n => n.name === "style:default-style" && attr(n, "style:family") === "paragraph").length, 0, "pinned writer has no paragraph default to overwrite or duplicate");
  if (sample.name === "odt-tab-empty-real-paragraph-control") {
    assert.equal(hash(parts.get("content.xml")!), "e2aa8bfdb8acca2414769439705660cd3f5354df8aa74787390d041ce063452f", "qualified real empty PAR retained");
    assert.deepEqual(actual.paragraphs.map(p => p.characters.map(c => c.text).join("")), sample.reference.paragraphs.map(p => p.text));
    assert.deepEqual(actual.paragraphs.filter(p => p.characters.length), before.paragraphs, "all original nonblank paragraph and character properties remain exact");
  } else if (sample.byteControl) {
    assert.equal(hash(parts.get("content.xml")!), sample.before.parts["content.xml"], "no-tab/table/story/empty-paragraph content remains byte-identical");
    assert.deepEqual(actual.root, before.root);
    assert.deepEqual(actual.paragraphs, before.paragraphs);
  } else {
    const characters = actual.paragraphs.flatMap(p => p.characters), tabs = characters.filter(c => c.kind === "tab");
    const referenceTabs = sample.reference.paragraphs.flatMap(p => p.tokens.filter(t => t.kind === "tab"));
    assert.deepEqual(tabs.map(t => tabStyle(t.properties)), referenceTabs.map(t => tabStyle(sample.reference.styles[t.style]! as Record<string, string>, true)));
    assert.ok(characters.every(c => c.text !== "\t" || c.kind === "tab"), "every TAB is a native text:tab");
    assert.ok(!actual.nodes.some(n => attr(n, "text:style-name") === "Source_20_Text"), "transport does not leave a monospace code style");
    const expected = before.paragraphs.flatMap(p => p.characters);
    let shift = 0;
    for (const edit of sample.textEdits) {
      const start = edit.start + shift, removed = [...edit.before].length, added = [...edit.after].length;
      assert.equal(expected.slice(start, start + removed).map(c => c.text).join(""), edit.before, "named baseline text delta");
      assert.equal(characters.slice(start, start + added).map(c => c.text).join(""), edit.after, "only the recorded tab delta is admitted");
      expected.splice(start, removed, ...characters.slice(start, start + added)); shift += added - removed;
    }
    assert.deepEqual(characters, expected, "every character outside the exact named deltas retains all properties");
    assert.deepEqual(actual.paragraphs.filter(p => p.characters.some(c => c.text !== "\t")).map(p => p.properties), before.paragraphs.map(p => p.properties), "existing paragraph properties remain exact");
  }
  const office = actual.stylesRoot.children.find(n => n.name === "office:styles")!, oldOffice = before.stylesRoot.children.find(n => n.name === "office:styles")!;
  const defaults = office.children.filter(n => n.name === "style:default-style" && attr(n, "style:family") === "paragraph");
  assert.equal(defaults.length, 1);
  assert.deepEqual(defaults[0]!.children.map(n => [n.name, n.attributes]), [["style:paragraph-properties", [{name: "style:tab-stop-distance", value: sample.referenceDefaultDistance, localName: "tab-stop-distance", namespace: "urn:oasis:names:tc:opendocument:xmlns:style:1.0"}]]]);
  assert.deepEqual({...office, children: office.children.filter(n => n !== defaults[0]), content: office.content.filter(n => n !== defaults[0])}, oldOffice);
  assert.deepEqual({...actual.stylesRoot, children: actual.stylesRoot.children.map(n => n === office ? oldOffice : n), content: actual.stylesRoot.content.map(n => n === office ? oldOffice : n)}, {...before.stylesRoot, declaration: '<?xml version="1.0" encoding="UTF-8"?>'}, "only the default tab distance and existing serializer declaration change styles.xml");
  assert.deepEqual([...parts.keys()].sort(), Object.keys(sample.before.parts).sort());
  for (const [name, digest] of Object.entries(sample.before.parts)) if (name !== "content.xml" && name !== "styles.xml") assert.equal(hash(parts.get(name)!), digest, name);
  if (sample.name === "odt-tab-nondefault1080-control") assert.equal(sample.referenceDefaultDistance, "0.75in", "the recorded custom document default is retained");
  else assert.equal(sample.referenceDefaultDistance, "0.5in");
  if (sample.name === "odt-tab-authored-stop1440-control") {
    assert.ok(sample.referenceExplicitStops.some(p => p["{urn:oasis:names:tc:opendocument:xmlns:style:1.0}position"] === "1in"));
    assert.deepEqual(actual.nodes.filter(n => n.name === "style:tab-stop").map(n => n.attributes.map(a => [a.localName, a.value])), [[["position", "1in"]]], "retain the recorded authored left stop");
  }
  if (sample.name === "odt-tab-whitespace-component") assert.deepEqual(sample.reference.paragraphs.map(p => p.text), [" BEFORE \tSAMPLE\tAFTER. ", "SECOND."], "retain native tabs and raw edge whitespace");
});

for (const route of ["command", "file"] as const) for (const name of ["rtf-breaks-tabs-odt-tab-repeat", "rtf-breaks-tabs-odt-tab-leading", "odt-tab-tab-only", "odt-tab-style-only-tab"])
it(`exposes native ODT tabs through ${route}: ${name}`, async () => {
  const sample = recorded.records.find(c => c.name === name)!, input = encode(sample.rtf), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "odt", "/input.rtf"];
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/input.odt")), actual = inspectXml(new TextDecoder().decode(parts.get("content.xml")), new TextDecoder().decode(parts.get("styles.xml")));
    assert.deepEqual(actual.paragraphs.map(p => p.characters.map(c => c.text).join("")), sample.expectedParagraphs);
    assert.deepEqual(actual.paragraphs.flatMap(p => p.characters.filter(c => c.kind === "tab").map(c => tabStyle(c.properties))), sample.reference.paragraphs.flatMap(p => p.tokens.filter(t => t.kind === "tab").map(t => tabStyle(sample.reference.styles[t.style]! as Record<string, string>, true))));
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const name of ["rtf-breaks-tabs-odt-tab-repeat", "odt-tab-tab-only", "odt-tab-style-only-tab"])
it(`keeps sync ODT rejection atomic for ${name}`, () => {
  const sample = recorded.records.find(c => c.name === name)!, input = encode(sample.rtf), saved = encode("previous ODT"), files = new Map([["/input.rtf", input], ["/input.odt", saved]]);
  assert.deepEqual(runSofficeCliSync(["--convert-to", "odt", "/input.rtf"], files), {exitCode: 1, stdout: "", stderr: "Error: ODT conversion requires the asynchronous runSofficeCli API\n"});
  assert.deepEqual(files.get("/input.rtf"), input); assert.deepEqual(files.get("/input.odt"), saved);
});

for (const mode of ["success", "input limit", "output limit", "cancel", "output open"] as const)
it(`bounds tabbed ODT I/O and keeps destination atomic on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), handles = new Set<unknown>();
  const sample = recorded.records.find(c => c.name === "rtf-breaks-tabs-odt-tab-repeat")!, input = encode(sample.rtf), saved = encode("previous ODT");
  const fs = {...backing,
    async open(...args: Parameters<typeof backing.open>) {
      if (args[1]?.access === "write") {if (mode === "output open") throw failure; if (mode === "cancel") controller.abort(failure);}
      const handle = await backing.open(...args); handles.add(handle); return handle;
    },
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 65536); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 65536); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.odt", saved);
    const operation = runSofficeFileCli(["--convert-to", "odt", "/input.rtf"], {filesystem: fs, signal: controller.signal, ...sinks, limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}});
    if (mode === "success") {
      assert.equal((await operation).exitCode, 0);
      const parts = readZipArchiveEntries(await readFuseFile(backing, "/input.odt"));
      assert.deepEqual(inspectXml(new TextDecoder().decode(parts.get("content.xml")), new TextDecoder().decode(parts.get("styles.xml"))).paragraphs.map(p => p.characters.map(c => c.text).join("")), sample.expectedParagraphs);
    } else {await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure); assert.deepEqual(await readFuseFile(backing, "/input.odt"), saved);}
    assert.equal(handles.size, 0); assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await backing.destroy();}
});

it("preserves repeated native ODT TAB/LF around UTF-8 input boundaries", async () => {
  const prefix = "A".repeat(4095), input = encode("{\\rtf1\\ansi\\uc1\\tab " + prefix + "\\u233?\\u30028?\\u-10179?\\u-8704?\\tab\\line " + "\\tab B".repeat(256) + "\\tab}"), files = new Map([["/input.rtf", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  const parts = readZipArchiveEntries(files.get("/input.odt")!), actual = inspectXml(new TextDecoder().decode(parts.get("content.xml")), new TextDecoder().decode(parts.get("styles.xml")));
  assert.deepEqual(actual.paragraphs.map(p => p.characters.map(c => c.text).join("")), ["\t" + prefix + "é界😀\t\n" + "\tB".repeat(256) + "\t"]);
  assert.equal(actual.nodes.filter(n => n.name === "text:tab").length, 259);
  assert.deepEqual(files.get("/input.rtf"), input);
});

it("retains exact saved/direct ODT reference pixels including styled TAB", () => {
  assert.equal(recorded.records.length, 33);
  for (const sample of recorded.records) {assert.equal(sample.directSavedPixelsEqual, true); assert.deepEqual(sample.directRasters, sample.savedRasters);}
  assert.equal(recorded.records.find(c => c.name === "odt-tab-style-only-tab")!.directSavedPixelsEqual, true);
});

it("preserves native tabs and custom spacing alongside editable citations", async () => {
  const input = encode(String.raw`{\rtf1\deftab1080\tab BEFORE\tab\tab {\field{\*\fldinst CITATION book}{\fldrslt A{\b B} C}}\tab\par\pard SECOND\tab}`);
  const files = new Map([["/input.rtf", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  const parts = readZipArchiveEntries(files.get("/input.odt")!);
  const actual = inspectXml(new TextDecoder().decode(parts.get("content.xml")), new TextDecoder().decode(parts.get("styles.xml")));
  assert.deepEqual(actual.paragraphs.map(p => p.characters.map(c => c.text).join("")), ["\tBEFORE\t\tAB C\t", "SECOND\t"]);
  assert.equal(actual.nodes.filter(n => n.name === "text:tab").length, 5);
  const fields = actual.nodes.filter(n => n.name === "text:bibliography-mark");
  assert.equal(fields.length, 1);
  assert.equal(attr(fields[0], "text:identifier"), "CITATION book");
  assert.equal(attr(fields[0], "text:title"), "AB C");
  const defaults = [...elements(actual.stylesRoot)].filter(n => n.name === "style:default-style" && attr(n, "style:family") === "paragraph");
  assert.equal(attr(defaults[0]?.children[0], "style:tab-stop-distance"), "0.75in");
  assert.deepEqual(files.get("/input.rtf"), input);
});
