import assert from "node:assert/strict";
import { it } from "node:test";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

// Paragraphs and embedded newlines recorded from LibreOffice WASM 2.7.2 RTF imports.
// Terminal breaks are excluded: its HTML importer strips trailing line feeds.
const cases = [
  {name: "plain", body: "Alpha Beta", paragraphs: ["Alpha Beta"]},
  {name: "internal", body: String.raw`Alpha\line Beta`, paragraphs: ["Alpha\nBeta"]},
  {name: "double", body: String.raw`Alpha\line\line Beta`, paragraphs: ["Alpha\n\nBeta"]},
  {name: "leading", body: String.raw`\line Alpha`, paragraphs: ["\nAlpha"]},
  {name: "paragraph", body: String.raw`Alpha\par Beta`, paragraphs: ["Alpha", "Beta"]},
  {name: "scoped", body: String.raw`Alpha{\line Beta}`, paragraphs: ["Alpha\nBeta"]},
  {name: "styled link", body: String.raw`Before {\field{\*\fldinst HYPERLINK "https://example.test/?a=1&b=2"}{\fldrslt {\b Alpha\line\line Beta}}} After\par \line <&\u233?>`, paragraphs: ["Before Alpha\n\nBeta After", "\n<&é>"]},
  {name: "paged", body: "a".repeat(4095) + String.raw`\line\line \u233?Beta`, paragraphs: ["a".repeat(4095) + "\n\néBeta"]}
];

for (const route of ["async", "file"] as const) for (const sample of cases) it(`preserves RTF HTML manual breaks (${route}, ${sample.name})`, async () => {
  const input = new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}}\f0\fs24 ${sample.body}}`);
  const original = input.slice(), args = ["--headless", "--convert-to", "html", "/input.rtf"];
  let output: Uint8Array;
  if (route === "async") {
    const files = new Map([["/input.rtf", input]]);
    assert.equal((await runSofficeCli(args, files)).exitCode, 0);
    output = files.get("/input.html")!;
    assert.deepEqual(files.get("/input.rtf"), original);
    if (sample.name === "double") {
      const syncFiles = new Map([["/input.rtf", input]]);
      assert.equal(runSofficeCliSync(args, syncFiles).exitCode, 0);
      assert.deepEqual(syncFiles.get("/input.html"), output);
    }
  } else {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.rtf", input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    assert.equal((await runSofficeFileCli(args, {filesystem: fs, ...sinks})).exitCode, 0);
    output = await readFuseFile(fs, "/input.html");
    if (sample.name === "double") {
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.html"), output);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.rtf"]);
  }
  const paragraphs: string[] = [], links: string[][] = [], bold: string[] = [];
  function visit(node: DefaultTreeAdapterMap["node"], paragraph = -1, anchor = -1, strong = -1) {
    if ("tagName" in node) {
      if (node.tagName === "p") { paragraph = paragraphs.length; paragraphs.push(""); }
      if (node.tagName === "a") { anchor = links.length; links.push([node.attrs.find(attr => attr.name === "href")!.value, ""]); }
      if (node.tagName === "b") { strong = bold.length; bold.push(""); }
    }
    const text = node.nodeName === "#text" && "value" in node ? node.value : node.nodeName === "br" ? "\n" : "";
    if (paragraph >= 0) paragraphs[paragraph] += text;
    if (anchor >= 0) links[anchor]![1] += text;
    if (strong >= 0) bold[strong] += text;
    if ("childNodes" in node) for (const child of node.childNodes) visit(child, paragraph, anchor, strong);
  }
  visit(parse(new TextDecoder().decode(output)));
  assert.deepEqual(paragraphs, sample.paragraphs);
  assert.deepEqual(links, sample.name === "styled link" ? [["https://example.test/?a=1&b=2", "Alpha\n\nBeta"]] : []);
  assert.equal(bold.join(""), sample.name === "styled link" ? "Alpha\n\nBeta" : "");
});

for (const mode of ["budget", "cancel", "write"] as const) it(`keeps manual-break HTML output atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new TextEncoder().encode(String.raw`{\rtf1 Alpha${String.raw`\line`.repeat(4096)} Beta}`), saved = new TextEncoder().encode("saved");
  await writeFuseFile(fs, "/input.rtf", input);
  await writeFuseFile(fs, "/input.html", saved);
  const scratch = new Set<unknown>();
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<typeof target.createAnonymous>>) => {
      const entry = await target.createAnonymous!(...args); scratch.add(entry.fh); return entry;
    };
    if (key === "release") return async (...args: Parameters<typeof target.release>) => {
      scratch.delete(args[1]); return target.release(...args);
    };
    if (key === "publish") return async (parent: Parameters<NonNullable<typeof target.publish>>[0], name: Uint8Array, chunks: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof target.publish>>[3]) => {
      const source = (async function* () {
        for await (const bytes of chunks) {
          if (mode === "write") throw failure;
          if (mode === "cancel") controller.abort(failure);
          yield bytes;
        }
      })();
      return target.publish!(parent, name, source, options);
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  await assert.rejects(runSofficeFileCli(["--convert-to", "html", "/input.rtf"], {
    filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 1000} : {},
    stdout: {async write() {}}, stderr: {async write() {assert.fail("unexpected diagnostic");}}
  }), error => mode === "budget" ? error instanceof RangeError : error === failure);
  assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(fs, "/input.html"), saved);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.rtf"]);
});
