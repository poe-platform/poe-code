import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import inputs from "./rtf-odt-left-cases.json" with {type: "json"};
import cases from "./rtf-odt-right-cases.json" with {type: "json"};
import leftControls from "./rtf-odt-left-controls.json" with {type: "json"};
import first from "./rtf-odt-first-cases.json" with {type: "json"};
import firstControls from "./rtf-odt-first-controls.json" with {type: "json"};
import normalized from "./rtf-odt-right-controls.json" with {type: "json"};
import aligned from "./rtf-odt-alignment-controls.json" with {type: "json"};
import controls from "./rtf-odt-family-controls.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM ODT exports,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0; no live reference tool.
const encode = (value: string) => new TextEncoder().encode(value);
const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes), root = parseXml(new TextDecoder().decode(parts.get("content.xml")), {retainContent: true});
  const common = parseXml(new TextDecoder().decode(parts.get("styles.xml")));
  const all = [...elements(root), ...elements(common)];
  const styles = new Map(all.filter(node => node.name === "style:style").map(node => [attr(node, "style:name"), node]));
  const defaults = all.find(node => node.name === "style:default-style" && attr(node, "style:family") === "paragraph")?.children.find(node => node.name === "style:paragraph-properties");
  const text = (node: XmlElement): string => node.name === "text:s" ? " ".repeat(Number(attr(node, "text:c") ?? 1)) : node.name === "text:tab" ? "\t" : node.name === "text:line-break" ? "\n" : node.content.map(child => child.kind === "element" ? text(child) : child.kind === "text" ? child.text : "").join("");
  const points = (value: string | undefined) => {
    if (value === undefined) return 0;
    assert.ok(value.endsWith("pt") || value.endsWith("in"));
    return Number(value.slice(0, -2)) * (value.endsWith("in") ? 72 : 1);
  };
  const paragraphs = [...elements(root)].filter(node => node.name === "text:p").map(node => {
    const properties: Record<string, string> = {};
    let style = styles.get(attr(node, "text:style-name"));
    const seen = new Set<XmlElement>();
    while (style) {
      assert.ok(!seen.has(style), "paragraph style inheritance must be acyclic"); seen.add(style);
      for (const a of style.children.find(node => node.name === "style:paragraph-properties")?.attributes ?? []) properties[a.name] ??= a.value;
      style = styles.get(attr(style, "style:parent-style-name"));
    }
    for (const a of defaults?.attributes ?? []) properties[a.name] ??= a.value;
    return {text: text(node), left: points(properties["fo:margin-left"]), first: points(properties["fo:text-indent"]), right: points(properties["fo:margin-right"]), alignment: properties["fo:text-align"] ?? "left"};
  });
  return {parts, root, paragraphs};
}
function unchangedProperties(actual: ReturnType<typeof inspect>, digest: string, stylesSHA256 = controls.baselineParts["styles.xml"]) {
  assert.deepEqual([...actual.parts.keys()].sort(), ["content.xml", ...Object.keys(controls.baselineParts)].sort());
  for (const [name, value] of Object.entries(controls.baselineParts)) assert.equal(hash(actual.parts.get(name)!), name === "styles.xml" ? stylesSHA256 : value, name);
  const paragraphStyles = new Map([...elements(actual.root)].filter(node => node.name === "style:style" && attr(node, "style:family") === "paragraph" && node.attributes.length === 2 && node.children.length === 1 && node.children[0]!.name === "style:paragraph-properties" && node.children[0]!.attributes.every(a => ["fo:text-align", "fo:margin-left", "fo:text-indent", "fo:margin-right"].includes(a.name))).map(node => [attr(node, "style:name"), node.children[0]!]));
  const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  // Resolve generated styles while retaining accepted alignment and left margins.
  const kerningStyles = new Set([...elements(actual.root)].filter(n => n.name === "style:style" && attr(n, "style:family") === "text" && n.children.length === 1 && n.children[0]!.name === "style:text-properties" && n.children[0]!.attributes.length === 1 && attr(n.children[0]!, "style:letter-kerning") !== undefined).map(n => attr(n, "style:name")));
  const canonical = (node: XmlElement): string => {
    // These Latin-only recordings predate explicit complex-script defaults.
    if (node.name === "style:style" && attr(node, "style:name")?.startsWith("RtfComplexFont")) {
      assert.deepEqual(Object.fromEntries(node.children[0]!.attributes.map(a => [a.name, a.value])), {
        "style:font-size-complex": "12pt", "style:font-family-complex": "Noto Sans", "style:font-style-complex": "normal"
      });
      return "";
    }
    if (node.name === "style:style" && kerningStyles.has(attr(node, "style:name"))) return "";
    if (node.name === "style:style" && paragraphStyles.has(attr(node, "style:name"))) return "";
    const style = paragraphStyles.get(attr(node, "text:style-name"));
    const attributes = node.attributes.filter(a => !style || a.name !== "text:style-name").map(a => ` ${a.name}="${escape(a.value)}"`);
    if (style) for (const name of ["fo:text-align", "fo:margin-left", "fo:text-indent"]) if (attr(style, name)) attributes.push(` ${name}="${escape(attr(style, name)!)}"`);
    const content = node.content.map(child => child.kind === "element" ? canonical(child) : child.kind === "text" ? escape(child.text) : "").join("");
    if (node.name === "text:span" && attr(node, "text:style-name")?.startsWith("RtfComplexFont")) return content;
    if (node.name === "text:span" && node.attributes.length === 1 && kerningStyles.has(attr(node, "text:style-name"))) return content;
    return `<${node.name}${attributes.sort().join("")}>${content}</${node.name}>`;
  };
  assert.equal(hash(canonical(actual.root)), digest, "only independently checked kerning and resolved right indent may change; preserve alignment, left/first indents, fonts, sections, tables and package defaults");
}

function rightIndent(actual: ReturnType<typeof inspect>, expected: readonly number[]) {
  assert.equal(actual.paragraphs.length, expected.length);
  actual.paragraphs.forEach((p, i) => assert.ok(Math.abs(p.right - expected[i]!) < 0.03, `paragraph ${i}: ${p.right} versus ${expected[i]}`));
}

const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

// Native list metadata and paragraph overrides are covered together in rtf-list-indent.test.ts.
for (const route of ["async", "file"] as const) for (const sample of cases)
it(`preserves recorded ODT right indent and pard reset: ${sample.name} (${route})`, async () => {
  const input = encode(inputs.find(c => c.name === sample.name)!.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  assert.equal(hash(input), inputs.find(c => c.name === sample.name)!.inputSHA256);
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "odt", "/input.rtf"];
    const result = route === "async" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const actual = inspect(route === "async" ? files.get("/input.odt")! : await readFuseFile(fs, "/input.odt"));
    rightIndent(actual, sample.right);
    const expectedFirst = first.find(c => c.name === sample.name)!.first;
    assert.ok(actual.paragraphs.every((p, i) => Math.abs(p.first - expectedFirst[i]!) < 0.03));
    assert.deepEqual(actual.paragraphs.map(p => p.left), inputs.find(c => c.name === sample.name)!.left);
    if (!sample.name.startsWith("list-") || sample.name === "list-plain") unchangedProperties(actual, sample.baselineContentSHA256);
    assert.deepEqual(route === "async" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const sample of normalized)
it(`preserves existing ODT normalization, alignment and fonts with right indent: ${sample.name}`, async () => {
  const prior = aligned.find(c => c.name === sample.name)!;
  const source = prior.rtf ?? controls.controls.find(c => c.name === sample.name)!.rtf.replace("\\rtf1", "\\rtf1\\qc");
  const input = encode(source.replace("\\rtf1", "\\rtf1\\li720\\fi360\\ri720")), files = new Map([["/input.rtf", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const actual = inspect(files.get("/input.odt")!);
  rightIndent(actual, sample.right);
  if (sample.name === "whitespace") {
    // Keep leading whitespace, retained expanded-space advances and the empty paragraph.
    assert.deepEqual(actual.paragraphs.map(p => p.text), [" BEFORE\u2006 \u2006 \u2006  SAMPLE\tX AFTER  .", "", "SECOND"]);
  }
  const expectedFirst = firstControls.find(c => c.name === sample.name)!.first;
  assert.ok(actual.paragraphs.every((p, i) => Math.abs(p.first - expectedFirst[i]!) < 0.03));
  assert.deepEqual(actual.paragraphs.map(p => p.left), leftControls.find(c => c.name === sample.name)!.left);
  // This exact joined PNG paragraph is fully checked in rtf-odt-png.test.ts; retain the original canonicalizer for every other record.
  if (sample.name === "picture") assert.equal(createHash("sha256").update(input).digest("hex"), "d8a68db017d8a94b1aa9fb132457cdce289f9de12b137a29386942e509f8d02c");
  else unchangedProperties(actual, sample.baselineContentSHA256, sample.name === "whitespace" || sample.name === "tabs-lines" ? controls.rtfDefaultTabStylesSHA256 : controls.rtfDefaultStylesSHA256);
  assert.deepEqual(files.get("/input.rtf"), input);
});

for (const route of ["async", "file"] as const) for (const [name, body, expected, left, first] of [
  ["signed twips and explicit zero", String.raw`\ri-37 A\par\ri1 B\par\ri0 C\par\ri721 D\par\pard E`, [-1.85, 0.05, 0, 36.05, 0], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0]],
  ["plain keeps RI, pard resets", String.raw`\ri720 A\plain B\par C\par\pard D`, [36, 36, 0], [0, 0, 0], [0, 0, 0]],
  ["group restoration", String.raw`\ri720 A{\ri-360 B\par}C\par\pard D`, [-18, 36, 0], [0, 0, 0], [0, 0, 0]],
  ["last paragraph control", String.raw`\ri720 A\ri-360 B\ri721\par\pard C`, [36.05, 0], [0, 0], [0, 0]],
  ["Unicode and blank paragraphs", String.raw`\ri720\par\par <&\u233?\par\pard \u-10179?\u-8704?`, [36, 36, 36, 0], [0, 0, 0, 0], [0, 0, 0, 0]],
  ["independent LI and FI", String.raw`\li720\fi-360\ri540 A\par\li360\fi180\ri720 B\par\ri0 C\par\pard D`, [27, 36, 0, 0], [36, 18, 18, 0], [-18, 9, 9, 0]],
  ["empty document", String.raw`\ri720`, [0], [0], [0]]
] as const)
it(`preserves ODT right-indent ${name} (${route})`, async () => {
  const input = encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Calibri;}}\fs22 ${body}}`), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "odt", "/input.rtf"];
    const result = route === "async" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const actual = inspect(route === "async" ? files.get("/input.odt")! : await readFuseFile(fs, "/input.odt"));
    rightIndent(actual, expected);
    assert.deepEqual(actual.paragraphs.map(p => p.first), first);
    assert.deepEqual(actual.paragraphs.map(p => p.left), left);
    assert.ok(actual.paragraphs.every(p => p.alignment === "left"));
    assert.deepEqual(route === "async" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

it("exposes ODT right indent through the command", async () => {
  const sample = cases.find(c => c.name === "indent-right")!, input = encode(inputs.find(c => c.name === sample.name)!.rtf), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(["--convert-to", "odt", "/input.rtf"]), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    const actual = inspect(await readFuseFile(fs, "/input.odt"));
    rightIndent(actual, sample.right);
    const expectedFirst = first.find(c => c.name === sample.name)!.first;
    assert.ok(actual.paragraphs.every((p, i) => Math.abs(p.first - expectedFirst[i]!) < 0.03));
    assert.deepEqual(actual.paragraphs.map(p => p.left), inputs.find(c => c.name === sample.name)!.left);
    unchangedProperties(actual, sample.baselineContentSHA256);
  } finally {await fs.destroy();}
});

for (const name of ["indent-combined", "indent-right"]) for (const mode of ["success", "input limit", "output limit", "cancel", "output open"] as const)
it(`bounds right-indented ODT I/O and preserves destination on ${mode} (${name})`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = encode(inputs.find(sample => sample.name === name)!.rtf), saved = encode("previous ODT");
  const scratch = new Set<unknown>();
  const fs = {...backing,
    async open(...args: Parameters<typeof backing.open>) {
      if (args[1]?.access === "write") {
        if (mode === "output open") throw failure;
        if (mode === "cancel") controller.abort(failure);
      }
      const handle = await backing.open(...args); scratch.add(handle); return handle;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 65536); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {
      assert.ok(args[3].length <= 65536);
      return backing.write!(...args);
    }
  };
  try {
    await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.odt", saved);
    const operation = runSofficeFileCli(["--convert-to", "odt", "/input.rtf"], {
      filesystem: fs, signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 8} : {},
      stdout: {async write() {}}, stderr: {async write() {assert.fail("unexpected diagnostic");}}
    });
    if (mode === "success") {
      assert.equal((await operation).exitCode, 0);
      rightIndent(inspect(await readFuseFile(backing, "/input.odt")), cases.find(c => c.name === name)!.right);
    } else {
      await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/input.odt"), saved);
    }
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await backing.destroy();}
});

it("keeps synchronous ODT rejection atomic", () => {
  const input = encode(inputs.find(c => c.name === "indent-right")!.rtf), saved = encode("previous ODT");
  const files = new Map([["/input.rtf", input], ["/input.odt", saved]]);
  assert.deepEqual(runSofficeCliSync(["--convert-to", "odt", "/input.rtf"], files), {exitCode: 1, stdout: "", stderr: "Error: ODT conversion requires the asynchronous runSofficeCli API\n"});
  assert.deepEqual([...files], [["/input.rtf", input], ["/input.odt", saved]]);
});
