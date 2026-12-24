import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxMetadata} from "./docx-parts.js";
import cases from "./html-docx-strike-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 with pinned fonts, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Single strikethrough and explicit none are independent of bold/italic/underline.
// Explanatory LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// swhtml.cxx STRIKE_ON and svxcss1.cxx ParseCSS1_text_decoration.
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
    assert.ok(props?.children.every(n => n.name === "w:rFonts" || n.name === "w:sz" && n.attributes.some(a => a.localName === "val" && a.value === "24") || n.name === "w:strike" || n.name === "w:u" || n.name === "w:i" || n.name === "w:b" || n.name === "w:lang") ?? true);
    const strike = props?.children.some(n => n.name === "w:strike" && !n.attributes.some(a => a.localName === "val" && ["0", "false", "off"].includes(a.value))) ?? false;
    return run.children.filter(n => n.name === "w:t").flatMap(n => [...n.text].map(text => ({text, strike})));
  });
  return {nodes, characters};
}
function check(output: Uint8Array, sample: typeof cases[number]) {
  const {nodes, characters} = inspect(output);
  assert.deepEqual(characters, sample.runs.flatMap(run => [...run.text].map(text => ({text, strike: run.strike}))));
  if (sample.name === "nested-reset" || sample.name === "s-reset") {
    const reset = nodes.find(n => n.name === "w:r" && n.children.some(t => t.name === "w:t" && t.text === "Target"));
    assert.ok(reset?.children.some(p => p.name === "w:rPr" && p.children.some(c => c.name === "w:strike" && c.attributes.some(a => a.localName === "val" && a.value === "false"))));
  }
  assert.equal(nodes.filter(n => n.name === "w:p").length, 1);
  for (const name of ["w:tbl", "w:tr", "w:tc"]) assert.equal(nodes.filter(n => n.name === name).length, sample.name === "cell" ? 1 : 0);
}

// All HTML entry points share the buffered DOCX writer; run the matrix once.
for (const sample of cases) it(`preserves recorded HTML DOCX strike ${sample.name}`, () => {
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const result = runSofficeCliSync(["--headless", "--convert-to", "docx", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/input.docx")!, sample);
  if (sample.name === "plain") assert.equal(createHash("sha256").update(readZipArchiveEntries(files.get("/input.docx")!).get("word/document.xml")!).digest("hex"), "a56191c0d75c4cc576a3eeedd0024f8f0fba6a05964c500a74c4b6626a4c9eeb", "plain document XML with resolved 12pt Times New Roman and paragraph spacing");
  assert.deepEqual(input, original);
});

for (const route of ["command", "file", "async"] as const) it(`preserves scoped HTML strike through ${route}`, async () => {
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

it("keeps strike resets, other properties, escaped text and cells independent", () => {
  const input = encode('<p>Before</p><table><tr><td style="text-decoration:line-through">A &amp; <span style="text-decoration:none">é😀</span> Z</td><td>plain <b>B<i><u><s>&lt;U&gt;<span style="text-decoration:none">N</span></s></u>I</i>B</b></td></tr><tr><td></td><td>after</td></tr></table><p>End</p>');
  const files = new Map([["/input.html", input]]), original = input.slice();
  assert.equal(runSofficeCliSync(["--convert-to", "docx", "/input.html"], files).exitCode, 0);
  const {nodes, characters} = inspect(files.get("/input.docx")!);
  assert.equal(characters.map(c => c.text).join(""), "BeforeA & é😀 Zplain B<U>NIBafterEnd");
  assert.equal(characters.filter(c => c.strike).map(c => c.text).join(""), "A &  Z<U>");
  for (const [property, expected] of [["w:b", "B<U>NIB"], ["w:i", "<U>NI"], ["w:u", "<U>"]]) {
    const runs = nodes.filter(n => n.name === "w:r" && n.children.some(p => p.name === "w:rPr" && p.children.some(c => c.name === property && !c.attributes.some(a => a.localName === "val" && a.value === "none"))));
    assert.equal(runs.flatMap(run => run.children.filter(n => n.name === "w:t").map(n => n.text)).join(""), expected);
  }
  const resets = nodes.filter(n => n.name === "w:r" && n.children.some(p => p.name === "w:rPr" && p.children.some(c => c.name === "w:strike" && c.attributes.some(a => a.localName === "val" && a.value === "false"))));
  assert.ok(resets.some(run => run.children.some(n => n.name === "w:t" && n.text === "é😀")));
  assert.ok(resets.some(run => run.children.some(n => n.name === "w:t" && n.text.includes("N"))));
  const cells = nodes.filter(n => n.name === "w:tc");
  assert.deepEqual(cells.map(cell => [...elements(cell)].filter(n => n.name === "w:t").map(n => n.text).join("")), ["A & é😀 Z", "plain B<U>NIB", "", "after"]);
  assert.equal(nodes.filter(n => n.name === "w:p").length, 6);
  assert.deepEqual(input, original);
});

for (const failure of ["input limit", "output limit", "cancel"] as const) it(`keeps HTML strike output atomic on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel strike conversion"), handles = new Set<unknown>();
  const input = encode(cases.find(c => c.name === "s")!.html), previous = encode("previous DOCX");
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
