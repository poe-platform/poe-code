import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import cases from "./rtf-odt-alignment-cases.json" with {type: "json"};
import normalized from "./rtf-odt-alignment-controls.json" with {type: "json"};
import controls from "./rtf-odt-family-controls.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM ODT exports,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0; no live reference tool.
const encode = (value: string) => new TextEncoder().encode(value);
const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes), root = parseXml(new TextDecoder().decode(parts.get("content.xml")), {retainContent: true});
  const styles = new Map([...elements(root)].filter(node => node.name === "style:style").map(node => [attr(node, "style:name"), node]));
  const text = (node: XmlElement): string => node.name === "text:s" ? " ".repeat(Number(attr(node, "text:c") ?? 1)) : node.name === "text:tab" ? "\t" : node.name === "text:line-break" ? "\n" : node.content.map(child => child.kind === "element" ? text(child) : child.kind === "text" ? child.text : "").join("");
  const paragraphs = [...elements(root)].filter(node => node.name === "text:p").map(node => {
    const style = styles.get(attr(node, "text:style-name"));
    const properties = style?.children.find(node => node.name === "style:paragraph-properties");
    const alignment = properties && attr(properties, "fo:text-align") || "left";
    return {text: text(node), alignment: alignment === "justify" ? "both" : alignment};
  });
  return {parts, root, paragraphs};
}
function unchangedProperties(actual: ReturnType<typeof inspect>, digest: string, stylesSHA256 = controls.baselineParts["styles.xml"]) {
  assert.deepEqual([...actual.parts.keys()].sort(), ["content.xml", ...Object.keys(controls.baselineParts)].sort());
  for (const [name, value] of Object.entries(controls.baselineParts)) assert.equal(hash(actual.parts.get(name)!), name === "styles.xml" ? stylesSHA256 : value, name);
  const alignmentStyles = new Set([...elements(actual.root)].filter(node => node.name === "style:style" && attr(node, "style:family") === "paragraph" && node.attributes.length === 2 && node.children.length === 1 && node.children[0]!.name === "style:paragraph-properties" && node.children[0]!.attributes.every(a => ["fo:text-align", "fo:margin-left", "fo:text-indent", "fo:margin-right"].includes(a.name))).map(node => attr(node, "style:name")));
  const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  const kerningStyles = new Set([...elements(actual.root)].filter(n => n.name === "style:style" && attr(n, "style:family") === "text" && n.children.length === 1 && n.children[0]!.name === "style:text-properties" && n.children[0]!.attributes.length === 1 && attr(n.children[0]!, "style:letter-kerning") !== undefined).map(n => attr(n, "style:name")));
  // The recorded alignment baseline predates explicit complex-script defaults.
  const complexStyles = new Set([...elements(actual.root)].filter(node => node.name === "style:style" && attr(node, "style:name")?.startsWith("RtfComplexFont")).map(node => {
    assert.equal(node.children.length, 1);
    assert.deepEqual(Object.fromEntries(node.children[0]!.attributes.map(a => [a.name, a.value])), {
      "style:font-size-complex": "12pt", "style:font-family-complex": "Noto Sans", "style:font-style-complex": "normal"
    });
    return attr(node, "style:name");
  }));
  const canonical = (node: XmlElement): string => {
    if (node.name === "style:style" && complexStyles.has(attr(node, "style:name"))) return "";
    if (node.name === "style:style" && kerningStyles.has(attr(node, "style:name"))) return "";
    if (node.name === "style:style" && alignmentStyles.has(attr(node, "style:name"))) return "";
    const attributes = node.attributes.filter(a => a.name !== "text:style-name" || !alignmentStyles.has(a.value));
    const content = node.content.map(child => child.kind === "element" ? canonical(child) : child.kind === "text" ? escape(child.text) : "").join("");
    if (node.name === "text:span" && node.attributes.length === 1 && (kerningStyles.has(attr(node, "text:style-name")) || complexStyles.has(attr(node, "text:style-name")))) return content;
    return `<${node.name}${attributes.map(a => ` ${a.name}="${escape(a.value)}"`).sort().join("")}>${content}</${node.name}>`;
  };
  assert.equal(hash(canonical(actual.root)), digest, "only independently checked kerning and paragraph alignment/indent style/reference may change; preserve fonts, sections, tables and package defaults");
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

for (const route of ["async", "file"] as const) for (const sample of cases)
it(`preserves recorded ODT alignment and pard reset: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  assert.equal(hash(input), sample.inputSHA256);
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "odt", "/input.rtf"];
    const result = route === "async" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const actual = inspect(route === "async" ? files.get("/input.odt")! : await readFuseFile(fs, "/input.odt"));
    assert.deepEqual(actual.paragraphs.map(p => p.alignment), sample.alignments);
    unchangedProperties(actual, sample.baselineContentSHA256);
    assert.deepEqual(route === "async" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const sample of normalized)
it(`preserves existing ODT normalization and fonts with alignment: ${sample.name}`, async () => {
  const source = sample.rtf ?? controls.controls.find(c => c.name === sample.name)!.rtf.replace("\\rtf1", "\\rtf1\\qc");
  const input = encode(source), files = new Map([["/input.rtf", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const actual = inspect(files.get("/input.odt")!);
  assert.deepEqual(actual.paragraphs.map(p => p.alignment), sample.alignments);
  // Retain the current expanded-space representation and its source blanks.
  if (sample.name === "whitespace") assert.deepEqual(actual.paragraphs.map(p => p.text), [" BEFORE\u2006 \u2006 \u2006  SAMPLE\tX AFTER  .", "", "SECOND"]);
  // This exact joined PNG paragraph is fully checked in rtf-odt-png.test.ts; retain the original canonicalizer for every other record.
  if (sample.name === "picture") assert.equal(createHash("sha256").update(input).digest("hex"), "6d333a03bbc2b179b96b0a1819eb0d04dbe69b3dd57d37c9609a6e7c3d357dab");
  else unchangedProperties(actual, sample.baselineContentSHA256, sample.name === "whitespace" || sample.name === "tabs-lines" ? controls.rtfDefaultTabStylesSHA256 : controls.rtfDefaultStylesSHA256);
  assert.deepEqual(files.get("/input.rtf"), input);
});

for (const route of ["async", "file"] as const) for (const [name, body, expected] of [
  ["explicit left and pard", String.raw`\qc A\par\ql B\par\qr C\par\pard D`, [{text: "A", alignment: "center"}, {text: "B", alignment: "left"}, {text: "C", alignment: "right"}, {text: "D", alignment: "left"}]],
  ["plain keeps alignment", String.raw`\qj A\plain B\par C\par\pard D`, [{text: "AB", alignment: "both"}, {text: "C", alignment: "both"}, {text: "D", alignment: "left"}]],
  ["group restoration", String.raw`\qc A{\qr B\par}C\par\pard D`, [{text: "AB", alignment: "right"}, {text: "C", alignment: "center"}, {text: "D", alignment: "left"}]],
  ["last paragraph control", String.raw`\ql A\qc B\qr\par\pard C`, [{text: "AB", alignment: "right"}, {text: "C", alignment: "left"}]],
  ["Unicode and empty paragraphs", String.raw`\qc\par\par <&\u233?\par\pard \u-10179?\u-8704?`, [{text: "", alignment: "center"}, {text: "", alignment: "center"}, {text: "<&é", alignment: "center"}, {text: "😀", alignment: "left"}]],
  ["empty document", String.raw`\qc`, [{text: "", alignment: "left"}]]
] as const)
it(`preserves ODT alignment ${name} (${route})`, async () => {
  const input = encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Calibri;}}\fs22 ${body}}`), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "odt", "/input.rtf"];
    const result = route === "async" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(inspect(route === "async" ? files.get("/input.odt")! : await readFuseFile(fs, "/input.odt")).paragraphs, expected);
    assert.deepEqual(route === "async" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

it("exposes ODT justification through the command", async () => {
  const sample = cases.find(c => c.name === "align-justify")!, input = encode(sample.rtf), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(["--convert-to", "odt", "/input.rtf"]), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    const actual = inspect(await readFuseFile(fs, "/input.odt"));
    assert.deepEqual(actual.paragraphs.map(p => p.alignment), sample.alignments);
    unchangedProperties(actual, sample.baselineContentSHA256);
  } finally {await fs.destroy();}
});

for (const mode of ["success", "input limit", "output limit", "cancel", "output open"] as const)
it(`bounds aligned ODT I/O and preserves destination on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = encode(cases.find(sample => sample.name === "align-center")!.rtf), saved = encode("previous ODT");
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
      assert.deepEqual(inspect(await readFuseFile(backing, "/input.odt")).paragraphs.map(p => p.alignment), ["center", "left"]);
    } else {
      await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/input.odt"), saved);
    }
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await backing.destroy();}
});
