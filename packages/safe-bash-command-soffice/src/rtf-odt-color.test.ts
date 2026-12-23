import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import inputs from "./rtf-docx-family-cases.json" with {type: "json"};
import recorded from "./rtf-odt-color-cases.json" with {type: "json"};
import controls from "./rtf-odt-family-controls.json" with {type: "json"};
import whitespace from "./rtf-odt-color-whitespace.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM ODT exports,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0; no live reference tool.
const encode = (value: string) => new TextEncoder().encode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function colors(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes), root = parseXml(new TextDecoder().decode(parts.get("content.xml")), {retainContent: true});
  const styles = new Map([...elements(root)].filter(node => node.name === "style:style").map(node => [attr(node, "style:name"), node]));
  const read = (node: XmlElement, color = "unspecified"): string[][] => {
    const properties = styles.get(attr(node, "text:style-name"))?.children.find(node => node.name === "style:text-properties");
    if (properties) color = attr(properties, "style:use-window-font-color") === "true" ? "auto" : attr(properties, "fo:color") ?? color;
    if (node.name === "text:s") return Array.from({length: Number(attr(node, "text:c") ?? 1)}, () => [" ", color]);
    if (node.name === "text:tab") return [["\t", color]];
    if (node.name === "text:line-break") return [["\n", color]];
    return node.content.flatMap(child => child.kind === "element" ? read(child, color) : child.kind === "text" ? [...child.text].map(character => [character, color]) : []);
  };
  return [...elements(root)].filter(node => node.name === "text:p").map(node => read(node));
}

for (const sample of recorded)
it(`preserves recorded RTF ODT colors and paragraph resets: ${sample.name}`, async () => {
  const source = inputs.find(input => input.name === sample.name)!, input = encode(source.rtf);
  assert.equal(createHash("sha256").update(input).digest("hex"), source.inputSHA256);
  const files = new Map([["/input.rtf", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(colors(files.get("/input.odt")!), sample.paragraphs.map(runs => runs.flatMap(run => [...run.text].map(character => [character, run.color]))));
  assert.deepEqual(files.get("/input.rtf"), input);
});

for (const sample of inputs.filter(sample => sample.name === "color-automatic" || sample.name === "color-explicit-black"))
it(`distinguishes ODT authored black and automatic resets: ${sample.name}`, async () => {
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(colors(files.get("/input.odt")!).flat(), sample.runs.flatMap(run => [...run.text].map(character => [character, run.color === "auto" ? "auto" : `#${run.color}`])));
});

for (const [name, body, expected] of [
  ["explicit black, automatic and plain resets", String.raw`A{\cf1\b\i\fs27 B{\cf0 C}{\plain D}E}F\par\plain G`, [[['A', 'auto'], ['B', '#000000'], ['C', 'auto'], ['D', 'auto'], ['E', '#000000'], ['F', 'auto']], [['G', 'auto']]]],
  ["RGB, half-points and nested family/emphasis", String.raw`\cf2\fs23 A{\f1\b\i\cf3\fs37 \u233?{\cf0 C}\fs22 D\plain E}F\par\plain G`, [[['A', '#010203'], ['é', '#fe8007'], ['C', 'auto'], ['D', '#fe8007'], ['E', 'auto'], ['F', '#010203']], [['G', 'auto']]]],
  ["Unicode and XML escapes", String.raw`\cf2 <&\u233?{\cf3 \u945?}\cf1 \u-10179?\u-8704?`, [[['<', '#010203'], ['&', '#010203'], ['é', '#010203'], ['α', '#fe8007'], ['😀', '#000000']]]],
  ["empty groups and paragraphs", String.raw`\cf2 A{\cf3 }\par\par\cf0 B\par`, [[['A', '#010203']], [], [['B', 'auto']]]],
  ["empty document", "", [[]]]
] as const)
it(`retains scoped ODT colors for ${name}`, async () => {
  const input = encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Calibri;}{\f1 Arial;}}{\colortbl;\red0\green0\blue0;\red1\green2\blue3;\red254\green128\blue7;}${body}}`);
  const files = new Map([["/input.rtf", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(colors(files.get("/input.odt")!), expected);
  assert.deepEqual(files.get("/input.rtf"), input);
});

for (const route of ["file", "command"] as const)
it(`exposes scoped RTF ODT colors through ${route}`, async () => {
  const sample = recorded.find(sample => sample.name === "color-mixed")!;
  const input = encode(inputs.find(input => input.name === sample.name)!.rtf), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--headless", "--convert-to", "odt", "/input.rtf"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(colors(await readFuseFile(fs, "/input.odt")), sample.paragraphs.map(runs => runs.flatMap(run => [...run.text].map(character => [character, run.color]))));
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const sample of controls.controls)
it(`preserves normalized color ownership for ${sample.name}`, async () => {
  const input = encode(sample.rtf.replace("\\rtf1", String.raw`\rtf1{\colortbl;\red204\green0\blue0;\red0\green51\blue204;\red0\green0\blue0;\red1\green254\blue3;}`)
    .replaceAll("\\f0", "\\f0\\cf0").replaceAll("\\f1", "\\f1\\cf1").replaceAll("\\f2", "\\f2\\cf2").replaceAll("\\f3", "\\f3\\cf3").replaceAll("\\f4", "\\f4\\cf4"));
  if (sample.name === "whitespace") assert.equal(createHash("sha256").update(input).digest("hex"), whitespace.inputSHA256);
  const rgb = new Map([["Calibri", "auto"], ["Arial", "#cc0000"], ["Courier New", "#0033cc"], ["Liberation Mono", "#000000"], ['ACME & "Sans" <One>', "#01fe03"]]);
  const files = new Map([["/input.rtf", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  // The color-transformed whitespace input has its own qualified WASM export.
  const expected = sample.name === "whitespace"
    ? whitespace.paragraphs.map(runs => runs.flatMap(run => [...run.text].map(character => [character, run.color])))
    : sample.paragraphs.map(runs => runs.flatMap(([text, family]) => [...text!].map(character => [character, family ? rgb.get(family) : "auto"])));
  if (sample.name === "no-font-table") expected[0]!.unshift([" ", "auto"]);
  assert.deepEqual(colors(files.get("/input.odt")!), expected);
  assert.deepEqual(files.get("/input.rtf"), input);
});
