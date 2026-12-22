import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/docx-html-endnotes/recorded.json" with { type: "json" };

type Node = DefaultTreeAdapterMap["node"];
type Element = DefaultTreeAdapterMap["element"];
function elements(node: Node): Element[] {
  return [...("tagName" in node ? [node] : []), ...("childNodes" in node ? node.childNodes.flatMap(elements) : [])];
}
const attribute = (node: Element, name: string) => node.attrs.find(attr => attr.name === name)?.value;
function text(node: Node): string {
  if ("tagName" in node && node.tagName === "a" && ["sdendnoteanc", "sdendnotesym"].includes(attribute(node, "class") ?? "")) return "";
  return "value" in node ? node.value : "childNodes" in node ? node.childNodes.map(text).join("") : "";
}
function checkNotes(html: string, expected: typeof recorded[number]) {
  const all = elements(parse(html));
  const anchors = all.filter(node => node.tagName === "a");
  const references = anchors.filter(node => attribute(node, "class") === "sdendnoteanc");
  assert.equal(references.length, expected.notes.length, html);
  assert.equal(anchors.filter(node => attribute(node, "class") === "sdfootnoteanc").length, 0);
  const targets = all.flatMap(node => [...new Set([attribute(node, "id"), attribute(node, "name")].filter(value => value !== undefined))]);
  assert.equal(new Set(targets).size, targets.length, "note targets must be unique");
  const bodies: Element[] = [];
  for (const [index, reference] of references.entries()) {
    assert.equal(reference.childNodes.map(text).join(""), ["i", "ii"][index]);
    const name = attribute(reference, "name");
    assert.ok(name);
    const symbol = anchors.find(node => `#${attribute(node, "name")}` === attribute(reference, "href"));
    assert.ok(symbol, "each endnote reference resolves to its symbol");
    assert.equal(attribute(symbol, "class"), "sdendnotesym");
    assert.equal(attribute(symbol, "href"), `#${name}`);
    assert.equal(symbol.childNodes.map(text).join(""), ["i", "ii"][index]);
    const body = all.find(node => node.tagName === "div" && elements(node).includes(symbol));
    assert.ok(body, "each endnote has a separate body");
    assert.equal(text(body).trim(), expected.notes[index]!.text);
    bodies.push(body);
  }
  const body = all.find(node => node.tagName === "body")!;
  assert.equal(body.childNodes.filter(node => !bodies.includes(node as Element)).map(text).join("").split("\n").join(""), expected.bodyText);
}

for (const expected of recorded) {
  const input = readFileSync(new URL(`./fixtures/docx-html-endnotes/${expected.variant}.docx`, import.meta.url));
  for (const route of ["async", "sync"] as const) it(`preserves linked DOCX endnotes in ${route} HTML: ${expected.variant}`, async () => {
    checkNotes(readFileSync(new URL(`./fixtures/docx-html-endnotes/${expected.variant}.diagnostic.html`, import.meta.url), "utf8"), expected);
    const original = Buffer.from(input);
    const files = new Map<string, Uint8Array>([["/input.docx", input]]);
    const args = ["--convert-to", "html", "/input.docx"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    checkNotes(new TextDecoder().decode(files.get("/input.html")), expected);
    assert.deepEqual(input, original);
    assert.deepEqual([...files.keys()], ["/input.docx", "/input.html"]);
  });
}

for (const route of ["command", "file"] as const) it(`preserves endnote bindings through the ${route} route`, async () => {
  const input = readFileSync(new URL("./fixtures/docx-html-endnotes/pair.docx", import.meta.url));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "html", "/input.docx"];
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
  });
  assert.equal(result.exitCode, 0);
  checkNotes(new TextDecoder().decode(await readFuseFile(fs, "/input.html")), recorded[1]!);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), new Uint8Array(input));
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.html"]);
});

it("orders endnotes by reference rather than part order and escapes note text", async () => {
  const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${namespace}"><w:body><w:p><w:r><w:t xml:space="preserve">Before </w:t><w:endnoteReference w:id="8"/><w:t xml:space="preserve"> between </w:t><w:endnoteReference w:id="3"/><w:t xml:space="preserve"> after.</w:t></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": '<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes" Target="endnotes.xml"/></Relationships>',
    "word/endnotes.xml": `<w:endnotes xmlns:w="${namespace}"><w:endnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:endnote><w:endnote w:id="3"><w:p><w:r><w:endnoteRef/><w:t>Second &amp; final.</w:t></w:r></w:p></w:endnote><w:endnote w:id="8"><w:p><w:r><w:endnoteRef/><w:t>&lt;First&gt; note.</w:t></w:r></w:p></w:endnote></w:endnotes>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
  for (const route of ["async", "sync"] as const) {
    const files = new Map([["/input.docx", input]]);
    const args = ["--convert-to", "html", "/input.docx"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    checkNotes(new TextDecoder().decode(files.get("/input.html")), {variant: "order", bodyText: "Before  between  after.", notes: [{kind: "endnote", text: "<First> note."}, {kind: "endnote", text: "Second & final."}]});
  }
});

for (const mode of ["missing", "budget", "cancel"] as const) it(`keeps endnote HTML output atomic on ${mode}`, async () => {
  const parts = readZipArchiveEntries(readFileSync(new URL("./fixtures/docx-html-endnotes/pair.docx", import.meta.url)));
  if (mode === "missing") parts.delete("word/endnotes.xml");
  const input = createStoredZipArchive(Object.fromEntries(parts));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancelled");
  const saved = new TextEncoder().encode("existing output");
  await writeFuseFile(fs, "/input.docx", input);
  await writeFuseFile(fs, "/input.html", saved);
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {
      controller.abort(reason);
      return target.publish!(...args);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  }});
  let stderr = "";
  const result = runSofficeFileCli(["--convert-to", "html", "/input.docx"], {
    filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 100} : {},
    stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  if (mode === "missing") {
    assert.equal((await result).exitCode, 1);
    assert.ok(stderr.includes("endnote"), stderr);
  } else await assert.rejects(result, error => mode === "cancel" ? error === reason : error instanceof RangeError);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), new Uint8Array(input));
  assert.deepEqual(await readFuseFile(fs, "/input.html"), saved);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.html"]);
});
