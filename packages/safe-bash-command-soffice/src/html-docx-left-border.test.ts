import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import samples from "./fixtures/html-docx-left-border.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. The source and reference DOCX
// hashes identify the original bytes. DOCX rounds Writer's 1.4pt clearance to 1pt.
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(bytes: Uint8Array) {
  return [...elements(parseXml(decode(readZipArchiveEntries(bytes).get("word/document.xml"))))]
    .filter(node => node.name === "w:p").map(paragraph => {
      const borders = paragraph.children.find(node => node.name === "w:pPr")?.children.find(node => node.name === "w:pBdr");
      assert.ok(!borders || borders.children.every(node => node.name === "w:left"));
      const left = borders?.children[0];
      return {text: [...elements(paragraph)].filter(node => node.name === "w:t").map(node => node.text).join(""),
        left: left ? Object.fromEntries(left.attributes.map(attribute => [attribute.localName, attribute.value])) : null};
    });
}

for (const route of ["sync", "async", "file", "command"] as const)
for (const sample of route === "sync" ? samples : samples.slice(0, 1))
test(`HTML DOCX left border matches recorded Writer properties: ${sample.name} (${route})`, async () => {
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.html"];
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSha256);
  try {
    await writeFuseFile(fs, "/input.html", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(inspect(route === "sync" || route === "async" ? files.get("/output/input.docx")! : await readFuseFile(fs, "/output/input.docx")), sample.paragraphs);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), original);
    if (route === "file" || route === "command") {
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.html", "output"]);
      assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode(entry.name)), ["input.docx"]);
    }
  } finally {await fs.destroy();}
});

test("HTML DOCX left borders preserve the rest of the document and reset to the omitted control", () => {
  const outputs = samples.map(sample => {
    const files = new Map([["/input.html", encode(sample.html)]]);
    assert.equal(runSofficeCliSync(["--convert-to", "docx", "/input.html"], files).exitCode, 0);
    return readZipArchiveEntries(files.get("/input.docx")!);
  });
  const [positive, reset, control] = outputs;
  assert.deepEqual(reset, control);
  const xml = decode(positive!.get("word/document.xml"));
  const border = '<w:pPr><w:pBdr><w:left w:val="single" w:sz="16" w:space="1" w:color="CC0000"/></w:pBdr></w:pPr>';
  assert.ok(xml.includes(border));
  positive!.set("word/document.xml", encode(xml.replace(border, "")));
  assert.deepEqual(positive, control);
});

test("HTML DOCX borders share paragraph properties and reset independently", () => {
  for (const reset of ["", "border-top:none;", "border-left:none;", "border-bottom:none;", "border-right:none;"]) {
    const html = samples[0]!.html.replace("border-left:2pt solid #cc0000;", `border-top:3pt solid #00cc00;border-left:2pt solid #cc0000;border-bottom:1pt solid #0000cc;border-right:4pt solid #cccc00;${reset}`);
    const files = new Map([["/input.html", encode(html)]]);
    assert.equal(runSofficeCliSync(["--convert-to", "docx", "/input.html"], files).exitCode, 0);
    const document = parseXml(decode(readZipArchiveEntries(files.get("/input.docx")!).get("word/document.xml")));
    const borders = [...elements(document)].filter(node => node.name === "w:pBdr");
    assert.equal(borders.length, 1);
    assert.deepEqual(borders[0]!.children.map(node => ({side: node.localName, ...Object.fromEntries(node.attributes.map(attribute => [attribute.localName, attribute.value]))})), [
      ...reset.includes("border-top") ? [] : [{side: "top", val: "single", sz: "24", space: "1", color: "00CC00"}],
      ...reset.includes("border-left") ? [] : [{side: "left", val: "single", sz: "16", space: "1", color: "CC0000"}],
      ...reset.includes("border-bottom") ? [] : [{side: "bottom", val: "single", sz: "8", space: "1", color: "0000CC"}],
      ...reset.includes("border-right") ? [] : [{side: "right", val: "single", sz: "32", space: "1", color: "CCCC00"}]
    ]);
  }
});

for (const failure of ["input limit", "output limit", "cancel"] as const)
test(`HTML DOCX left border output stays atomic on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel left border"), handles = new Set<unknown>();
  const input = encode(samples[0]!.html), previous = encode("previous DOCX");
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
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.html"]);
  } finally {await backing.destroy();}
});
