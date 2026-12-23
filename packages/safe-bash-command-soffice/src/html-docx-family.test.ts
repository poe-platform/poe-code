import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxMetadata} from "./docx-parts.js";
import cases from "./html-docx-family-cases.json" with {type: "json"};

// Recorded effective DOCX families from @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0 with pinned fonts.
// The default Liberation Serif and Times New Roman render the same recorded face.
// Generic CSS families and class matching are independently owned import concerns.
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  assert.deepEqual([...parts.keys()].sort(), [...Object.keys(docxMetadata), "word/document.xml"].sort());
  for (const [name, content] of Object.entries(docxMetadata)) assert.deepEqual(parts.get(name), encode(content), name);
  const nodes = [...elements(parseXml(decode(parts.get("word/document.xml"))))];
  const characters = nodes.filter(n => n.name === "w:r").flatMap(run => {
    const props = run.children.find(n => n.name === "w:rPr");
    assert.ok(props?.children.every(n => ["w:rFonts", "w:color", "w:sz", "w:b", "w:i", "w:u", "w:strike"].includes(n.name)) ?? true);
    const fonts = props?.children.find(n => n.name === "w:rFonts");
    const family = fonts?.attributes.find(a => a.localName === "ascii")?.value;
    assert.equal(fonts?.attributes.find(a => a.localName === "hAnsi")?.value, family);
    return run.children.filter(n => n.name === "w:t").flatMap(n => [...n.text].map(text => ({text, family})));
  });
  return {nodes, characters};
}
function check(output: Uint8Array, sample: typeof cases[number]) {
  const {nodes, characters} = inspect(output);
  assert.deepEqual(characters, sample.runs.flatMap(run => [...run.text].map(text => ({text, family: run.family === "Liberation Serif" ? "Times New Roman" : run.family}))));
  assert.equal(nodes.filter(n => n.name === "w:p").length, 1);
  for (const name of ["w:tbl", "w:tr", "w:tc"]) assert.equal(nodes.filter(n => n.name === name).length, sample.name === "courier-cell" ? 1 : 0);
}

for (const sample of cases) it(`preserves recorded HTML DOCX font family ${sample.name}`, () => {
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const result = runSofficeCliSync(["--headless", "--convert-to", "docx", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/input.docx")!, sample);
  assert.deepEqual(input, original);
});

for (const route of ["command", "file", "async"] as const) it(`preserves scoped HTML families through ${route}`, async () => {
  const sample = cases.find(c => c.name === (route === "command" ? "courier-cell" : "nested-reset"))!;
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "docx", "/input.html"];
  try {
    await writeFuseFile(fs, "/input.html", input);
    const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
    });
    assert.equal(result.exitCode, 0);
    check(route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"), sample);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), original);
    assert.deepEqual(route === "async" ? [...files.keys()].sort() : (await readFuseDirectory(fs, "/")).map(e => "/" + decode(e.name)).sort(), ["/input.docx", "/input.html"]);
  } finally {await fs.destroy();}
});

it("keeps nested families, other formatting, escaped text and table cells independent", () => {
  const input = encode('<p>Before</p><table><tr><td style="font-family:Courier New">A &amp; <span style="font-family:Arial;color:#c02030;font-size:18pt"><b><i><u><s>é😀</s></u></i></b></span> Z</td><td>plain <span style="font-family:Calibri">&lt;B&gt;</span></td></tr><tr><td></td><td>after</td></tr></table><p>End</p>');
  const files = new Map([["/input.html", input]]), original = input.slice();
  assert.equal(runSofficeCliSync(["--convert-to", "docx", "/input.html"], files).exitCode, 0);
  const {nodes, characters} = inspect(files.get("/input.docx")!);
  const runs = [{text: "Before", family: "Times New Roman"}, {text: "A & ", family: "Courier New"}, {text: "é😀", family: "Arial"}, {text: " Z", family: "Courier New"}, {text: "plain ", family: "Times New Roman"}, {text: "<B>", family: "Calibri"}, {text: "afterEnd", family: "Times New Roman"}];
  assert.deepEqual(characters, runs.flatMap(run => [...run.text].map(text => ({text, family: run.family}))));
  const formatted = nodes.find(n => n.name === "w:r" && n.children.some(c => c.name === "w:t" && c.text === "é😀"))!;
  const props = formatted.children.find(n => n.name === "w:rPr")!.children;
  for (const name of ["w:b", "w:i", "w:u", "w:strike"]) assert.ok(props.some(n => n.name === name));
  assert.ok(props.some(n => n.name === "w:sz" && n.attributes.some(a => a.localName === "val" && a.value === "36")));
  assert.ok(props.some(n => n.name === "w:color" && n.attributes.some(a => a.localName === "val" && a.value === "c02030")));
  assert.deepEqual(nodes.filter(n => n.name === "w:tc").map(cell => [...elements(cell)].filter(n => n.name === "w:t").map(n => n.text).join("")), ["A & é😀 Z", "plain <B>", "", "after"]);
  assert.equal(nodes.filter(n => n.name === "w:p").length, 6);
  assert.deepEqual(input, original);
});
