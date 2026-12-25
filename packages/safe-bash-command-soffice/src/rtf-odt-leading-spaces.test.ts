import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-odt-leading-spaces.json" with {type: "json"};

// Exact recorded Matbee WASM paragraphs and effective character properties.
// Empty and space-only paragraph controls remain explicit.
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
function textStyle(p: Record<string, string>, reference = false) {
  const fo = reference ? "{urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0}" : "fo:", st = reference ? "{urn:oasis:names:tc:opendocument:xmlns:style:1.0}" : "style:";
  return [p[reference ? st + "font-name" : fo + "font-family"], p[fo + "font-size"], p[st + "use-window-font-color"] === "true" ? "auto" : p[fo + "color"] ?? "auto", p[st + "letter-kerning"], p[fo + "font-weight"] ?? "normal", p[fo + "font-style"] ?? "normal", p[st + "text-underline-style"] ?? "none", p[st + "text-line-through-style"] ?? "none"];
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

for (const sample of recorded.records) it(`preserves qualified ODT leading spaces: ${sample.name}`, async () => {
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]);
  assert.equal(hash(input), sample.inputSHA256);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  const bytes = files.get("/input.odt")!, parts = readZipArchiveEntries(bytes);
  const actual = inspectXml(new TextDecoder().decode(parts.get("content.xml")), new TextDecoder().decode(parts.get("styles.xml")));
  const before = inspectXml(sample.before.xml, sample.before.stylesXml);
  assert.deepEqual(actual.paragraphs.map(p => p.characters.map(c => c.text).join("")), sample.expectedParagraphs);
  assert.deepEqual(files.get("/input.rtf"), input);
  assert.deepEqual([...parts.keys()].sort(), Object.keys(sample.before.parts).sort());
  for (const [name, digest] of Object.entries(sample.before.parts)) if (name !== "content.xml") assert.equal(hash(parts.get(name)!), digest, name);
  const expected = before.paragraphs.map(p => ({...p, characters: [...p.characters]}));
  if (sample.name === "leading-empty-paragraph") {
    assert.equal(hash(bytes), "87f252b7af5c25856cb3fba261535e6eac643e6f819da38018d497187478ab29", "qualified retained first paragraph");
    expected.unshift(actual.paragraphs[0]!);
  }
  else if (sample.name === "leading-space-only-paragraph") {
    assert.equal(hash(bytes), "daa1cc46a3a468e8e9647c1488843ca154484a7dbb1513e9bbb89ec01150a921", "qualified retained first paragraph");
    expected.unshift(actual.paragraphs[0]!);
  }
  else if (!sample.leadingEdits.length) assert.equal(hash(bytes), sample.before.sha256, "named control retains complete package bytes");
  for (const edit of sample.leadingEdits) {
    assert.equal(edit.start, 0);
    const added = actual.paragraphs[edit.paragraph]!.characters.slice(edit.start, edit.start + edit.text.length);
    assert.equal(added.map(c => c.text).join(""), edit.text, "only the exact leading U+0020 insertion is admitted");
    const reference = sample.reference.paragraphs[edit.paragraph]!.characters.slice(edit.start, edit.start + edit.text.length);
    assert.deepEqual(added.map(c => textStyle(c.properties)), reference.map(c => textStyle(sample.reference.styles[c.style]! as Record<string, string>, true)), "leading-space fonts, size, kerning and emphasis match the qualified reference");
    expected[edit.paragraph]!.characters.splice(edit.start, 0, ...added);
  }
  assert.deepEqual(actual.paragraphs, expected, "all existing characters and paragraph properties remain exact");
  assert.ok(!actual.nodes.some(n => attr(n, "text:style-name") === "Source_20_Text"), "literal carrier cannot override the authored font with monospace");
  if (!sample.residual) assert.deepEqual(actual.paragraphs.map(p => p.characters.map(c => c.text).join("")), sample.reference.paragraphs.map(p => p.text));
  if (sample.name === "leading-empty-paragraph") assert.deepEqual(sample.reference.paragraphs.map(p => p.text), ["", "Alpha Beta"]);
  if (sample.name === "leading-space-only-paragraph") assert.deepEqual(sample.reference.paragraphs.map(p => p.text), [" ", "Alpha Beta"]);
});

for (const route of ["command", "file"] as const) for (const name of ["rtf-inline-whitespace-leading", "leading-initial-split-spaces", "leading-following-paragraph", "leading-space-then-line"])
it(`exposes ODT leading spaces through ${route}: ${name}`, async () => {
  const sample = recorded.records.find(c => c.name === name)!, input = encode(sample.rtf), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "odt", "/input.rtf"];
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/input.odt")), actual = inspectXml(new TextDecoder().decode(parts.get("content.xml")), new TextDecoder().decode(parts.get("styles.xml")));
    assert.deepEqual(actual.paragraphs.map(p => p.characters.map(c => c.text).join("")), sample.expectedParagraphs);
    for (const edit of sample.leadingEdits) assert.deepEqual(actual.paragraphs[edit.paragraph]!.characters.slice(0, edit.text.length).map(c => textStyle(c.properties)), sample.reference.paragraphs[edit.paragraph]!.characters.slice(0, edit.text.length).map(c => textStyle(sample.reference.styles[c.style]! as Record<string, string>, true)));
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const sample of recorded.records) it(`keeps leading-space sync ODT rejection atomic: ${sample.name}`, () => {
  const input = encode(sample.rtf), saved = encode("previous ODT"), files = new Map([["/input.rtf", input], ["/input.odt", saved]]);
  assert.deepEqual(runSofficeCliSync(["--convert-to", "odt", "/input.rtf"], files), {exitCode: 1, stdout: "", stderr: "Error: ODT conversion requires the asynchronous runSofficeCli API\n"});
  assert.deepEqual(files.get("/input.rtf"), input); assert.deepEqual(files.get("/input.odt"), saved);
});

for (const mode of ["success", "input limit", "output limit", "cancel", "output open"] as const)
it(`bounds leading-space ODT I/O and keeps destination atomic on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), handles = new Set<unknown>();
  const sample = recorded.records.find(c => c.name === "leading-initial-split-spaces")!, input = encode(sample.rtf), saved = encode("previous ODT");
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
