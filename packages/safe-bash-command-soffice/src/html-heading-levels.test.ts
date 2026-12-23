import assert from "node:assert/strict";
import {it} from "node:test";
import {parse, type DefaultTreeAdapterMap} from "parse5";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import cases from "./html-heading-level-cases.json" with {type: "json"};

// Input HTML and paragraph outlines extracted from recorded ODT exports by
// @matbee/libreoffice-converter 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Evidence archive SHA-256: 619ea736c89a3c50c4a234a7ace08219f25f7d5522401789fbc12084e0ce1be6.
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
function htmlText(node: DefaultTreeAdapterMap["node"]): string {
  return "value" in node ? node.value : "childNodes" in node ? node.childNodes.map(htmlText).join("") : "";
}
function xmlText(node: XmlElement): string {
  return node.content.map(part => part.kind === "element" ? xmlText(part) : part.kind === "text" ? part.text : "").join("");
}
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function verify(output: Uint8Array, format: string, sample: typeof cases[number]) {
  if (format === "html") {
    const root = parse(decode(output)).childNodes.find(node => node.nodeName === "html");
    assert.ok(root && "childNodes" in root);
    const body = root.childNodes.find(node => node.nodeName === "body");
    assert.ok(body && "childNodes" in body);
    assert.deepEqual(body.childNodes.filter(node => "tagName" in node).map(node => ({tag: node.nodeName, text: htmlText(node)})),
      sample.paragraphs.map(({level, text}) => ({tag: level ? `h${level}` : "p", text})));
  } else {
    const parts = readZipArchiveEntries(output);
    assert.equal(decode(parts.get("mimetype")), "application/vnd.oasis.opendocument.text");
    const body = parseXml(decode(parts.get("content.xml"))).children.find(node => node.name === "office:body")?.children.find(node => node.name === "office:text");
    assert.ok(body);
    assert.deepEqual([...elements(body)].filter(node => node.name === "text:h" || node.name === "text:p").map(node => ({
      tag: node.name, level: Number(node.attributes.find(attr => attr.name === "text:outline-level")?.value ?? 0), text: xmlText(node)
    })), sample.paragraphs.map(({level, text}) => ({tag: level ? "text:h" : "text:p", level, text})));
  }
}

for (const format of ["html", "odt"]) for (const sample of cases)
it(`preserves recorded HTML heading hierarchy in ${format}: ${sample.name}`, async () => {
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", format, "--outdir", "/output", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  verify(files.get(`/output/input.${format}`)!, format, sample);
  assert.deepEqual(files.get("/input.html"), original);
  assert.deepEqual([...files.keys()].sort(), ["/input.html", `/output/input.${format}`]);
});

for (const route of ["sync", "file", "command"] as const)
it(`preserves mixed heading levels through ${route}`, async () => {
  const sample = cases.at(-1)!, input = encode(sample.html), original = input.slice();
  const format = route === "sync" ? "html" : "odt";
  const args = ["--headless", "--convert-to", format, "/input.htm"];
  if (route === "sync") {
    const files = new Map([["/input.htm", input]]), result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    verify(files.get("/input.html")!, format, sample);
    assert.deepEqual(files.get("/input.htm"), original);
    return;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.htm", input);
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io
    });
    assert.equal(result.exitCode, 0);
    verify(await readFuseFile(fs, "/input.odt"), format, sample);
    assert.deepEqual(await readFuseFile(fs, "/input.htm"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.htm", "input.odt"]);
  } finally {await fs.destroy();}
});

it("takes heading depth from the tag while retaining authored run and paragraph properties", () => {
  const blocks = parseHtmlBlocks('<h6 style="font-size:30pt;font-weight:normal;text-align:right;color:#123456"><i>A &amp; B</i></h6><p style="font-size:30pt;font-weight:bold">Body.</p><h2>Next.</h2><pre>Tail.</pre>');
  assert.deepEqual(blocks.map(block => block.outline), [{level: 6, title: "A & B"}, undefined, {level: 2, title: "Next."}, undefined]);
  assert.deepEqual(blocks.map(block => block.kind), ["heading", "paragraph", "heading", "paragraph"]);
  assert.equal(blocks[0]!.alignment, "right");
  assert.equal(blocks[0]!.spaceBefore, 3);
  assert.equal(blocks[0]!.spaceAfter, 3);
  const style = blocks[0]!.styles![0]!;
  assert.equal(style.size, 30);
  assert.equal(style.bold, false);
  assert.equal(style.italic, true);
  assert.equal(style.color, "123456");
  assert.equal(blocks[1]!.styles![0]!.bold, true);
});
