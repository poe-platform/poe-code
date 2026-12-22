import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./rtf-odt-double-strike-cases.json" with {type: "json"};
import controls from "./rtf-odt-double-strike-controls.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports and saved ODT rereads,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0; no live reference tool.
const encode = (value: string) => new TextEncoder().encode(value);
const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(xml: string) {
  const root = parseXml(xml, {retainContent: true});
  const styles = new Map([...elements(root)].filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
  const read = (node: XmlElement, inherited: Record<string, string> = {}): {text: string; properties: Record<string, string>}[] => {
    const properties = {...inherited}, style = styles.get(attr(node, "text:style-name"));
    for (const a of style?.children.find(n => n.name === "style:text-properties")?.attributes ?? []) properties[a.name] = a.value;
    const tokens = (text: string) => [...text].map(text => ({text, properties}));
    if (node.name === "text:s") return tokens(" ".repeat(Number(attr(node, "text:c") ?? 1)));
    if (node.name === "text:tab") return tokens("\t");
    if (node.name === "text:line-break") return tokens("\n");
    return node.content.flatMap(c => c.kind === "element" ? read(c, properties) : c.kind === "text" ? tokens(c.text) : []);
  };
  return {root, styles, paragraphs: [...elements(root)].filter(n => n.name === "text:p" || n.name === "text:h").map(n => read(n))};
}
const state = (p: Record<string, string>, prefix = "style:") => [p[prefix + "text-line-through-style"] ?? "none", p[prefix + "text-line-through-type"] ?? "single"];
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

function check(bytes: Uint8Array, sample: typeof recorded.cases[number]) {
  const parts = readZipArchiveEntries(bytes), actual = inspect(new TextDecoder().decode(parts.get("content.xml"))), before = inspect(sample.baselineXml);
  assert.deepEqual([...parts.keys()].sort(), ["content.xml", ...Object.keys(sample.baselineParts)].sort());
  for (const [name, digest] of Object.entries(sample.baselineParts)) assert.equal(hash(parts.get(name)!), digest, name);
  // Preserve every existing character property, including whitespace and LF.
  // Only the two admitted strike properties may be added; reference checks
  // below independently retain single/none ownership at every character.
  const other = (paragraphs: typeof actual.paragraphs) => paragraphs.map(p => p.map(c => ({text: c.text,
    properties: Object.fromEntries(Object.entries(c.properties).filter(([name]) => name !== "style:text-line-through-style" && name !== "style:text-line-through-type"))})));
  assert.deepEqual(other(actual.paragraphs), other(before.paragraphs));
  const added = [...actual.styles].filter(([name]) => !before.styles.has(name));
  assert.ok(added.length <= 1);
  for (const [, style] of added) {
    assert.equal(attr(style, "style:family"), "text");
    assert.equal(style.children.length, 1);
    assert.equal(style.children[0]!.name, "style:text-properties");
    assert.deepEqual(style.children[0]!.attributes, [
      {name: "style:text-line-through-style", localName: "text-line-through-style", namespace: "urn:oasis:names:tc:opendocument:xmlns:style:1.0", value: "solid"},
      {name: "style:text-line-through-type", localName: "text-line-through-type", namespace: "urn:oasis:names:tc:opendocument:xmlns:style:1.0", value: "double"}
    ]);
  }
  // Run boundaries can split equal font spans. Outside these spans, preserve
  // the entire XML tree, including paragraph, page and link attributes.
  const addedNames = new Set(added.map(([name]) => name));
  const tree = (node: XmlElement): unknown => node.name === "style:style" && addedNames.has(attr(node, "style:name")) ? []
    : node.name === "text:span" && node.attributes.length === 1 && attr(node, "text:style-name") !== undefined ? node.content.flatMap(c => c.kind === "element" ? [tree(c)] : c.kind === "text" ? [...c.text] : [])
      : [node.name, node.attributes, node.content.flatMap(c => c.kind === "element" ? [tree(c)] : c.kind === "text" ? [...c.text] : [])];
  const flatten = (value: unknown): unknown[] => Array.isArray(value) ? value.flatMap(flatten) : [value];
  assert.deepEqual(flatten(tree(actual.root)), flatten(tree(before.root)));
  if (sample.excluded) {assert.equal(hash(bytes), sample.baselineSHA256); return;}
  const reference = sample.referenceParagraphs.map(p => p.tokens.flatMap(t => [...t.text].map(text => ({text,
    state: state(recorded.properties[t.properties] as Record<string, string>, "{urn:oasis:names:tc:opendocument:xmlns:style:1.0}")}))));
  const indices = reference.map(p => p.map((_c, i) => i));
  if (sample.name === "odt-double-strike-unicode-space-tab-on" || sample.name === "odt-double-strike-unicode-space-tab-off") {
    assert.deepEqual(reference.map(p => p.map(c => c.text).join("")), ["BEFORE <&éα\u00a0A\u2006 \u2006 B\tC\nD AFTER.", "SECOND."]);
    assert.deepEqual(actual.paragraphs.map(p => p.map(c => c.text).join("")), ["BEFORE <&éα\u00a0A B\tC\nD AFTER.", "SECOND."]);
    // These two immutable inputs retain their complete raw reference strings.
    indices[0] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28];
    assert.deepEqual([13, 15, 16].map(i => reference[0]![i]!.text), ["\u2006", "\u2006", " "]);
    assert.equal(reference[0]![18]!.text, "\t");
    assert.equal(actual.paragraphs[0]![15]!.text, "\t");
  } else if (sample.name === "odt-double-strike-space-nbsp-gaps-on" || sample.name === "odt-double-strike-space-nbsp-gaps-off") {
    assert.deepEqual(reference.map(p => p.map(c => c.text).join("")), ["BEFORE One Two\u2006 \u2006 Three\u00a0Four AFTER.", "SECOND."]);
    assert.deepEqual(actual.paragraphs.map(p => p.map(c => c.text).join("")), ["BEFORE One Two Three\u00a0Four AFTER.", "SECOND."]);
    indices[0] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34];
    assert.deepEqual([14, 16, 17].map(i => reference[0]![i]!.text), ["\u2006", "\u2006", " "]);
  } else assert.deepEqual(actual.paragraphs.map(p => p.map(c => c.text).join("")), reference.map(p => p.map(c => c.text).join("")));
  assert.equal(actual.paragraphs.length, reference.length);
  for (const [p, paragraph] of actual.paragraphs.entries()) {
    assert.equal(paragraph.length, indices[p]!.length);
    // Exact recorded indices for each named input retain the pre-existing raw
    // explicit-none versus absent-type distinction. No global off-state rule.
    for (const i of sample.inactiveTypeIndices[p]!) assert.deepEqual(reference[p]![i]!.state, ["none", "none"]);
    for (const [i, character] of paragraph.entries()) {
      const at = indices[p]![i]!, expected = reference[p]![at]!;
      if (sample.inactiveTypeIndices[p]!.some(index => index === at)) {
        assert.deepEqual(state(character.properties), ["none", "single"]);
        assert.deepEqual(character.properties, before.paragraphs[p]![i]!.properties);
      } else assert.deepEqual(state(character.properties), expected.state);
    }
  }
  if (!reference.flat().some(c => c.state[0] === "solid" && c.state[1] === "double")) assert.equal(hash(bytes), sample.baselineSHA256);
}

for (const sample of recorded.cases) it(`preserves recorded ODT double strikethrough and all other properties: ${sample.name}`, async () => {
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]);
  assert.equal(hash(input), sample.inputSHA256);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/input.odt")!, sample);
  assert.deepEqual(files.get("/input.rtf"), input);
});

for (const route of ["command", "file"] as const) for (const name of ["rtf-complex-decoration-odt-double-strike-mixed-off", "odt-double-strike-manual-line-on"])
it(`exposes scoped ODT double strikethrough through ${route}: ${name}`, async () => {
  const sample = recorded.cases.find(c => c.name === name)!, input = encode(sample.rtf), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "odt", "/input.rtf"];
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    check(await readFuseFile(fs, "/input.odt"), sample);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const sample of recorded.cases) it(`keeps synchronous ODT rejection atomic for double strikethrough: ${sample.name}`, () => {
  const input = encode(sample.rtf), saved = encode("previous ODT"), files = new Map([["/input.rtf", input], ["/input.odt", saved]]);
  assert.deepEqual(runSofficeCliSync(["--convert-to", "odt", "/input.rtf"], files), {exitCode: 1, stdout: "", stderr: "Error: ODT conversion requires the asynchronous runSofficeCli API\n"});
  assert.deepEqual([...files], [["/input.rtf", input], ["/input.odt", saved]]);
});

for (const sample of controls) it(`preserves prior decoration and non-ODT bytes: ${sample.name}`, async () => {
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]);
  assert.equal(hash(input), sample.inputSHA256);
  const args = ["--convert-to", sample.format, "/input.rtf"];
  if (sample.route === "sync") {
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(hash(files.get("/input." + sample.format)!), sample.baselineSHA256);
    assert.deepEqual(files.get("/input.rtf"), input);
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.rtf", input);
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
      assert.equal(result.exitCode, 0);
      assert.equal(hash(await readFuseFile(fs, "/input." + sample.format)), sample.baselineSHA256);
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    } finally {await fs.destroy();}
  }
});

for (const mode of ["success", "input limit", "output limit", "cancel", "output open"] as const)
it(`bounds double-struck ODT I/O and preserves destination on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const sample = recorded.cases.find(c => c.name === "odt-double-strike-manual-line-on")!, input = encode(sample.rtf), saved = encode("previous ODT"), handles = new Set<unknown>();
  const fs = {...backing,
    async open(...args: Parameters<typeof backing.open>) {
      if (args[1]?.access === "write") {
        if (mode === "output open") throw failure;
        if (mode === "cancel") controller.abort(failure);
      }
      const handle = await backing.open(...args); handles.add(handle); return handle;
    },
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 65536); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 65536); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.odt", saved);
    const operation = runSofficeFileCli(["--convert-to", "odt", "/input.rtf"], {filesystem: fs, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 8} : {}, ...sinks});
    if (mode === "success") {assert.equal((await operation).exitCode, 0); check(await readFuseFile(backing, "/input.odt"), sample);}
    else {await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure); assert.deepEqual(await readFuseFile(backing, "/input.odt"), saved);}
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await backing.destroy();}
});
