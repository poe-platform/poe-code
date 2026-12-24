import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./html-docx-breaks-cases.json" with {type: "json"};

// Recorded DOCX text/break elements from @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0 with pinned assets/fonts.
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function paragraphs(bytes: Uint8Array) {
  return [...elements(parseXml(decode(readZipArchiveEntries(bytes).get("word/document.xml"))))].filter(n => n.name === "w:p");
}
function check(bytes: Uint8Array, sample: typeof cases[number]) {
  assert.deepEqual(paragraphs(bytes).map(p => [...elements(p)].flatMap(n => {
    if (n.name === "w:br") return [{kind: "br"}];
    if (n.name !== "w:t" || !n.text) return [];
    assert.ok(!n.text.includes("\n"), "line breaks must be editable OOXML elements");
    return [...n.text].map(text => ({kind: "t", text}));
  })), sample.paragraphs.map(p => p.flatMap(n => n.kind === "t" ? [...n.text!].map(text => ({kind: "t", text})) : [n])));
}

for (const sample of cases) it(`preserves recorded HTML DOCX internal breaks: ${sample.name}`, () => {
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const result = runSofficeCliSync(["--headless", "--convert-to", "docx", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/input.docx")!, sample);
  assert.deepEqual(input, original);
});

it("keeps breaks in their styled runs and bookmarks in the same paragraph", () => {
  const input = encode('<p>Before</p><p>Alpha<b><i><u><span id="mark" style="color:red;font-size:18pt">&amp;<br>é😀<br>&lt;Beta&gt;</span></u></i></b>Gamma</p><p>After</p>');
  const files = new Map([["/input.html", input]]);
  assert.equal(runSofficeCliSync(["--convert-to", "docx", "/input.html"], files).exitCode, 0);
  const blocks = paragraphs(files.get("/input.docx")!);
  assert.equal(blocks.length, 3);
  const nodes = [...elements(blocks[1]!)];
  assert.deepEqual(nodes.filter(n => n.name === "w:t").map(n => n.text).join(""), "Alpha&é😀<Beta>Gamma");
  assert.equal(nodes.filter(n => n.name === "w:bookmarkStart").length, 1);
  assert.equal(nodes.filter(n => n.name === "w:bookmarkEnd").length, 1);
  const breaks = nodes.filter(n => n.name === "w:r").flatMap(run => run.children.filter(n => n.name === "w:br").map(() => run));
  assert.equal(breaks.length, 2);
  for (const run of breaks) {
    const props = run.children.find(n => n.name === "w:rPr")!.children;
    for (const name of ["w:b", "w:i", "w:u"]) assert.ok(props.some(n => n.name === name));
    for (const [name, value] of [["w:color", "ff0000"], ["w:sz", "36"]]) {
      assert.ok(props.some(n => n.name === name && n.attributes.some(a => a.name === "w:val" && a.value === value)));
    }
  }
});

for (const route of ["async", "file", "command"] as const) it(`preserves HTML DOCX breaks through ${route}`, async () => {
  const sample = cases.find(c => c.name === "double")!, input = encode(sample.html), original = input.slice();
  const files = new Map([["/input.html", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.html"];
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
  try {
    await writeFuseFile(fs, "/input.html", input);
    const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
    });
    assert.equal(result.exitCode, 0);
    check(route === "async" ? files.get("/output/input.docx")! : await readFuseFile(fs, "/output/input.docx"), sample);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), original);
  } finally {await fs.destroy();}
});

it("leaves PRE newline serialization separate from ordinary HTML breaks", () => {
  const files = new Map([["/input.html", encode("<pre>Alpha\n\nBeta</pre>")]]);
  assert.equal(runSofficeCliSync(["--convert-to", "docx", "/input.html"], files).exitCode, 0);
  const blocks = paragraphs(files.get("/input.docx")!);
  assert.deepEqual(blocks.map(block => [...elements(block)].filter(n => n.name === "w:t").map(n => n.text).join("")), ["Alpha", "", "Beta"]);
  assert.ok(!blocks.flatMap(block => [...elements(block)]).some(n => n.name === "w:br"));
});
