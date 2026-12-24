import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxMetadata} from "./docx-parts.js";
import cases from "./html-docx-background-cases.json" with {type: "json"};

// Recorded solid run fills from @matbee/libreoffice-converter 2.7.2 with pinned fonts,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. These compare text and shading only.
// Table-cell background import is separate from this body DOCX writer regression.
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  assert.deepEqual([...parts.keys()].sort(), [...Object.keys(docxMetadata), "word/document.xml"].sort());
  for (const [name, content] of Object.entries(docxMetadata)) assert.deepEqual(parts.get(name), encode(content), name);
  const nodes = [...elements(parseXml(decode(parts.get("word/document.xml"))))];
  assert.ok(nodes.filter(n => n.name === "w:pPr").every(n => !n.children.some(c => c.name === "w:shd")), "no paragraph fill");
  assert.ok(!nodes.some(n => n.name === "w:highlight"), "RGB backgrounds stay editable run shading");
  const characters = nodes.filter(n => n.name === "w:r").flatMap(run => {
    const shading = run.children.find(n => n.name === "w:rPr")?.children.find(n => n.name === "w:shd");
    if (shading) assert.equal(shading.attributes.find(a => a.localName === "val")?.value, "clear");
    const fill = shading?.attributes.find(a => a.localName === "fill")?.value.toUpperCase() ?? null;
    return run.children.filter(n => n.name === "w:t").flatMap(n => [...n.text].map(text => ({text, fill})));
  });
  return {nodes, characters};
}
function check(output: Uint8Array, sample: typeof cases[number]) {
  const {nodes, characters} = inspect(output);
  assert.deepEqual(characters, sample.runs.flatMap(run => [...run.text].map(text => ({text, fill: run.fill}))));
  assert.equal(nodes.filter(n => n.name === "w:p").length, 1);
}

// All public routes share the DOCX writer; run the recorded matrix once.
for (const sample of cases) it(`preserves recorded HTML DOCX background ${sample.name}`, () => {
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const result = runSofficeCliSync(["--headless", "--convert-to", "docx", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/input.docx")!, sample);
  if (sample.name === "plain" || sample.name === "transparent") assert.equal(createHash("sha256").update(readZipArchiveEntries(files.get("/input.docx")!).get("word/document.xml")!).digest("hex"), sample.name === "plain" ? "2c5e539b7a7e7d7c661c0232eb22187c6551a8a79de70a6de2fdb943d5aa6494" : "897997a3c58465fb9f89a64b16929c23f05d1f8e93990af7d90eebd2907bdd7e", "unshaded document XML with resolved paragraph spacing");
  assert.deepEqual(input, original);
});

for (const route of ["command", "file", "async"] as const) it(`preserves scoped HTML backgrounds through ${route}`, async () => {
  const sample = cases.find(c => c.name === (route === "command" ? "custom" : "nested-transparent"))!;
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

it("preserves other run properties, escaped text, Unicode and paragraph boundaries with backgrounds", () => {
  const html = '<p>Before <span style="background-color:#c02030;font-family:Arial;color:blue;font-size:18pt"><b><i><u><s>A &amp; <span style="background-color:transparent">é😀</span> &lt;Z&gt;</s></u></i></b></span> After.</p><p>End</p>';
  const files = new Map([["/input.html", encode(html)], ["/control.html", encode(html.replaceAll("background-color:#c02030;", "").replaceAll("background-color:transparent", ""))]]);
  assert.equal(runSofficeCliSync(["--convert-to", "docx", "/input.html", "/control.html"], files).exitCode, 0);
  const actual = inspect(files.get("/input.docx")!), control = inspect(files.get("/control.docx")!);
  const runs = [{text: "Before ", fill: null}, {text: "A & ", fill: "C02030"}, {text: "é😀", fill: null}, {text: " <Z>", fill: "C02030"}, {text: " After.End", fill: null}];
  assert.deepEqual(actual.characters, runs.flatMap(run => [...run.text].map(text => ({text, fill: run.fill}))));
  const properties = (nodes: XmlElement[]) => nodes.filter(n => n.name === "w:r").flatMap(run => {
    const props = run.children.find(n => n.name === "w:rPr")?.children.filter(n => n.name !== "w:shd") ?? [];
    return run.children.filter(n => n.name === "w:t").flatMap(n => [...n.text].map(text => ({text, props})));
  });
  assert.deepEqual(properties(actual.nodes), properties(control.nodes), "all other run properties unchanged");
  assert.equal(actual.nodes.filter(n => n.name === "w:p").length, 2);
});

for (const failure of ["input limit", "output limit", "cancel"] as const) it(`keeps HTML background output atomic on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel background conversion"), handles = new Set<unknown>();
  const input = encode(cases.find(c => c.name === "custom")!.html), previous = encode("previous DOCX");
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.html", input); await writeFuseFile(backing, "/input.docx", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.html"], {
      filesystem: fs, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: input.length - 1} : failure === "output limit" ? {maxOutputBytes: 1} : {},
      stderr: sinks.stderr, stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}
    }), failure === "cancel" ? reason : {name: "RangeError"});
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.html"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => decode(e.name)).sort(), ["input.docx", "input.html"]);
  } finally {await backing.destroy();}
});
