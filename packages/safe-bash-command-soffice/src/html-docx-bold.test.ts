import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxMetadata} from "./docx-parts.js";
import cases from "./html-docx-bold-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 with pinned fonts, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Strong includes its named style's weight.
// Explanatory LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// swhtml.cxx BOLD_ON, htmlcss1.cxx STRONG_ON, svxcss1.cxx ParseCSS1_font_weight.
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
    assert.ok(props?.children.every(n => n.name === "w:rFonts" || n.name === "w:sz" && n.attributes.some(a => a.localName === "val" && a.value === "24") || n.name === "w:b" || n.name === "w:i" || n.name === "w:lang" || n.name === "w:u" && n.attributes.some(a => a.localName === "val" && a.value === "none")) ?? true);
    const bold = props?.children.some(n => n.name === "w:b" && !n.attributes.some(a => a.localName === "val" && ["0", "false", "off"].includes(a.value))) ?? false;
    return run.children.filter(n => n.name === "w:t").flatMap(n => [...n.text].map(text => ({text, bold})));
  });
  return {nodes, characters};
}
function check(output: Uint8Array, sample: typeof cases[number]) {
  const {nodes, characters} = inspect(output);
  assert.deepEqual(characters, sample.runs.flatMap(run => [...run.text].map(text => ({text, bold: run.bold}))));
  assert.equal(nodes.filter(n => n.name === "w:p").length, 1);
  for (const name of ["w:tbl", "w:tr", "w:tc"]) assert.equal(nodes.filter(n => n.name === name).length, sample.name === "cell" ? 1 : 0);
}

// All HTML entry points share the buffered DOCX writer; run the matrix once.
for (const sample of cases) it(`preserves recorded HTML DOCX bold ${sample.name}`, () => {
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const result = runSofficeCliSync(["--headless", "--convert-to", "docx", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/input.docx")!, sample);
  if (sample.name === "plain" || sample.name === "b-reset") assert.equal(createHash("sha256").update(readZipArchiveEntries(files.get("/input.docx")!).get("word/document.xml")!).digest("hex"), "a56191c0d75c4cc576a3eeedd0024f8f0fba6a05964c500a74c4b6626a4c9eeb", "plain document XML with resolved 12pt Times New Roman and paragraph spacing");
  assert.deepEqual(input, original);
});

for (const route of ["command", "file", "async"] as const) it(`preserves scoped HTML bold through ${route}`, async () => {
  const sample = cases.find(c => c.name === (route === "command" ? "cell" : "nested-reset"))!;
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

it("keeps bold resets, escaped text and language scoped to their table cells", () => {
  const input = encode('<p>Before</p><table><tr><td style="font-weight:bold;so-language:fr-FR">A &amp; <span style="font-weight:normal">é😀</span> Z</td><td>plain <b><i style="font-family:Arial">&lt;B&gt;</i></b></td></tr><tr><td></td><td>after</td></tr></table><p>End</p>');
  const files = new Map([["/input.html", input]]), original = input.slice();
  assert.equal(runSofficeCliSync(["--convert-to", "docx", "/input.html"], files).exitCode, 0);
  const {nodes, characters} = inspect(files.get("/input.docx")!);
  assert.equal(characters.map(c => c.text).join(""), "BeforeA & é😀 Zplain <B>afterEnd");
  assert.equal(characters.filter(c => c.bold).map(c => c.text).join(""), "A &  Z<B>");
  const cells = nodes.filter(n => n.name === "w:tc");
  assert.deepEqual(cells.map(cell => [...elements(cell)].filter(n => n.name === "w:t").map(n => n.text).join("")), ["A & é😀 Z", "plain <B>", "", "after"]);
  assert.equal(nodes.filter(n => n.name === "w:p").length, 6);
  assert.ok([...elements(cells[0]!)].filter(n => n.name === "w:r").every(run => [...elements(run)].some(n => n.name === "w:lang" && n.attributes.some(a => a.name === "w:val" && a.value === "fr-FR"))));
  assert.deepEqual(input, original);
});

for (const failure of ["input limit", "output limit", "cancel"] as const) it(`keeps HTML bold output atomic on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel bold conversion"), handles = new Set<unknown>();
  const input = encode(cases.find(c => c.name === "b")!.html), previous = encode("previous DOCX");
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
