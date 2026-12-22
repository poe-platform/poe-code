import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import inputs from "./rtf-docx-family-cases.json" with {type: "json"};
import recorded from "./rtf-odt-family-cases.json" with {type: "json"};
import controls from "./rtf-odt-family-controls.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM ODT exports,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0; no live reference tool.
const encode = (value: string) => new TextEncoder().encode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes), root = parseXml(new TextDecoder().decode(parts.get("content.xml")), {retainContent: true});
  const styles = new Map([...elements(root)].filter(node => node.name === "style:style").map(node => [attr(node, "style:name"), node]));
  const read = (node: XmlElement, family?: string): (string | undefined)[][] => {
    const style = styles.get(attr(node, "text:style-name"));
    const properties = style?.children.find(node => node.name === "style:text-properties");
    family = properties && attr(properties, "fo:font-family") || family;
    if (node.name === "text:s") return Array.from({length: Number(attr(node, "text:c") ?? 1)}, () => [" ", family]);
    if (node.name === "text:tab") return [["\t", family]];
    if (node.name === "text:line-break") return [["\n", family]];
    return node.content.flatMap(child => child.kind === "element" ? read(child, family) : child.kind === "text" ? [...child.text].map(character => [character, family]) : []);
  };
  return {parts, root, paragraphs: [...elements(root)].filter(node => node.name === "text:p").map(node => read(node))};
}

function unchangedProperties(actual: ReturnType<typeof inspect>, contentSHA256: string, stylesSHA256 = controls.rtfDefaultStylesSHA256) {
  assert.deepEqual([...actual.parts.keys()].sort(), ["content.xml", ...Object.keys(controls.baselineParts)].sort());
  for (const [name, digest] of Object.entries(controls.baselineParts))
    assert.equal(createHash("sha256").update(actual.parts.get(name)!).digest("hex"), name === "styles.xml" ? stylesSHA256 : digest, name);
  const fontStyles = new Set([...elements(actual.root)].filter(node => node.name === "style:style" && attr(node, "style:family") === "text" && node.children.length === 1 && node.children[0]!.name === "style:text-properties" && node.children[0]!.attributes.length === 1 && (attr(node.children[0]!, "fo:font-family") || attr(node.children[0]!, "fo:font-size") || attr(node.children[0]!, "fo:color") || attr(node.children[0]!, "style:use-window-font-color") || attr(node.children[0]!, "style:letter-kerning"))).map(node => attr(node, "style:name")));
  const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  const canonical = (node: XmlElement): string => {
    if (node.name === "style:style" && fontStyles.has(attr(node, "style:name"))) return "";
    const content = node.content.map(child => child.kind === "element" ? canonical(child) : child.kind === "text" ? escape(child.text) : "").join("");
    if (node.name === "text:span" && fontStyles.has(attr(node, "text:style-name"))) return content;
    return `<${node.name}${node.attributes.map(a => ` ${a.name}="${escape(a.value)}"`).sort().join("")}>${content}</${node.name}>`;
  };
  assert.equal(createHash("sha256").update(canonical(actual.root)).digest("hex"), contentSHA256, "only family/size/color/kerning styles and their spans may change");
}

for (const sample of recorded)
it(`preserves recorded RTF ODT font families and resets: ${sample.name}`, async () => {
  const source = inputs.find(input => input.name === sample.name)!, input = encode(source.rtf), original = input.slice();
  assert.equal(createHash("sha256").update(input).digest("hex"), source.inputSHA256);
  const files = new Map([["/input.rtf", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const actual = inspect(files.get("/input.odt")!);
  unchangedProperties(actual, controls.recordedContentSHA256);
  assert.deepEqual(actual.paragraphs, sample.paragraphs.map(runs => runs.flatMap(run => [...run.text].map(character => [character, run.family]))));
  assert.deepEqual(files.get("/input.rtf"), original);
});

for (const mode of ["success", "input limit", "output limit", "cancel", "output open"] as const)
it(`bounds ODT family I/O and preserves destination on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = encode(inputs.find(sample => sample.name === "family-mixed")!.rtf), saved = encode("previous ODT");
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
      assert.equal(inspect(await readFuseFile(backing, "/input.odt")).paragraphs.flat().filter(([, family]) => family === "Arial").map(([character]) => character).join(""), "SAMPLE");
    } else {
      await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/input.odt"), saved);
    }
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await backing.destroy();}
});

for (const sample of controls.controls)
it(`preserves ODT structure and authored families for ${sample.name}`, async () => {
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const actual = inspect(files.get("/input.odt")!);
  // This exact joined PNG paragraph is fully checked in rtf-odt-png.test.ts; retain the original canonicalizer for every other record.
  if (sample.name === "picture") assert.equal(createHash("sha256").update(input).digest("hex"), "2c34acfe0e4a0af868658bbe7a7629c132aeec0c836bbf3349599d3019f1ee1c");
  else unchangedProperties(actual, sample.contentSHA256, sample.name === "whitespace" || sample.name === "tabs-lines" ? controls.rtfDefaultTabStylesSHA256 : controls.rtfDefaultStylesSHA256);
  assert.deepEqual(actual.paragraphs, sample.paragraphs.map(runs => runs.flatMap(([text, family]) => [...text!].map(character => [character, family ?? undefined]))));
  assert.deepEqual(files.get("/input.rtf"), input);
});

for (const route of ["file", "command"] as const)
it(`exposes scoped RTF ODT families through ${route}`, async () => {
  const sample = recorded.find(sample => sample.name === "family-mixed")!;
  const input = encode(inputs.find(input => input.name === sample.name)!.rtf), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--headless", "--convert-to", "odt", "/input.rtf"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(inspect(await readFuseFile(fs, "/input.odt")).paragraphs, sample.paragraphs.map(runs => runs.flatMap(run => [...run.text].map(character => [character, run.family]))));
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

it("restores the selected default font across nested groups and plain paragraphs", async () => {
  const input = encode(String.raw`{\rtf1\ansi\deff1{\fonttbl{\f0 Calibri;}{\f1 Arial;}{\f2 Courier New;}{\f3 Liberation Mono;}{\f4 ACME & "Sans" <One>;}}\plain A{\f2 B{\f3 C}\plain D}E\f4 F\f0 G\par\plain H\par}`);
  const files = new Map([["/input.rtf", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/input.odt")!).paragraphs, [
    [["A", "Arial"], ["B", "Courier New"], ["C", "Liberation Mono"], ["D", "Arial"], ["E", "Arial"], ["F", 'ACME & "Sans" <One>'], ["G", "Calibri"]],
    [["H", "Arial"]]
  ]);
});
