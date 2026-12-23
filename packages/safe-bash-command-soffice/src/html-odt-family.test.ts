import assert from "node:assert/strict";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import cases from "./html-docx-family-cases.json" with {type: "json"};

// The same input cases have recorded ODT family metadata from
// @matbee/libreoffice-converter 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Times New Roman and the default Liberation Serif share the recorded serif face.
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function check(output: Uint8Array, sample: typeof cases[number]) {
  const parts = readZipArchiveEntries(output), root = parseXml(decode(parts.get("content.xml"))), nodes = [...elements(root)];
  const fonts = new Map(nodes.filter(n => n.name === "style:font-face").map(n => [attr(n, "style:name"), attr(n, "svg:font-family")]));
  const styles = new Map(nodes.filter(n => n.name === "style:style").map(n => {
    const props = n.children.find(c => c.name === "style:text-properties"), font = props && attr(props, "style:font-name");
    if (font) assert.ok(fonts.has(font));
    return [attr(n, "style:name"), font ? fonts.get(font) : undefined];
  }));
  const characters: {text: string; family: string}[] = [];
  const visit = (node: XmlElement, inherited = "Times New Roman") => {
    const family = styles.get(attr(node, "text:style-name")) ?? inherited;
    if (node.name === "text:s") characters.push({text: " ", family});
    for (const part of node.content) {
      if (part.kind === "element") visit(part, family);
      else if (part.kind === "text") for (const text of part.text) characters.push({text, family});
    }
  };
  visit(nodes.find(n => n.name === "office:text")!);
  assert.deepEqual(characters, sample.runs.flatMap(run => [...run.text].map(text => ({text, family: run.family === "Liberation Serif" ? "Times New Roman" : run.family}))));
  assert.equal(nodes.filter(n => n.name === "text:p").length, 1);
  assert.equal(nodes.filter(n => n.name === "table:table-cell").length, sample.name === "courier-cell" ? 1 : 0);
  assert.ok(![...fonts.values()].some(family => ["Times-Roman", "Courier", "Helvetica"].includes(family ?? "")));
}
for (const sample of cases) it(`preserves recorded HTML ODT families: ${sample.name}`, async () => {
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/input.odt")!, sample);
  assert.deepEqual(input, original);
  assert.deepEqual([...files.keys()].sort(), ["/input.html", "/input.odt"]);
});
it("preserves table-cell families through the command and cleans working files", async () => {
  const sample = cases.find(c => c.name === "courier-cell")!, input = encode(sample.html), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.html", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "/input.html"]), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, diagnostic);
    check(await readFuseFile(fs, "/input.odt"), sample);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["input.html", "input.odt"]);
  } finally {await fs.destroy();}
});

for (const mode of ["cancel", "budget"] as const) it(`keeps the ODT destination unchanged and cleans storage on ${mode}`, async () => {
  const sample = cases.find(c => c.name === "nested-reset")!, input = encode(sample.html), saved = encode("existing output");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancelled");
  try {
    await writeFuseFile(fs, "/input.html", input);
    await writeFuseFile(fs, "/input.odt", saved);
    await assert.rejects(runSofficeFileCli(["--convert-to", "odt", "/input.html"], {
      filesystem: fs, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {if (mode === "cancel") controller.abort(reason);}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}
    }), error => mode === "cancel" ? error === reason : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["input.html", "input.odt"]);
  } finally {await fs.destroy();}
});
