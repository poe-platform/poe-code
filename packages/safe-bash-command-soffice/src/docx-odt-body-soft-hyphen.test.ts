import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  if (node.localName === "tab") return "\t";
  if (node.localName === "line-break") return "\n";
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}

function fixture(formatting = "", character = "<w:softHyphen/>", table = false, narrow = false) {
  const paragraph = `<w:p>${narrow ? '<w:pPr><w:ind w:right="8000"/></w:pPr>' : ""}<w:r><w:t xml:space="preserve">Keep </w:t></w:r><w:r><w:rPr>${formatting}</w:rPr><w:t>Alpha</w:t>${character}<w:t>Beta</w:t></w:r><w:r><w:t>After</w:t></w:r></w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${table ? `<w:tbl><w:tr><w:tc>${paragraph}</w:tc></w:tr></w:tbl>` : paragraph}</w:body></w:document>`)
  });
}
function check(output: Uint8Array, formatting = "", character = "\u00ad") {
  const parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const paragraph = nodes.find(node => node.localName === "p")!;
  assert.equal(text(paragraph), `Keep Alpha${character}BetaAfter`);
  const spans = [...elements(paragraph)].filter(node => node.localName === "span");
  const hyphen = spans.find(node => text(node).includes(character)) ?? paragraph;
  assert.ok(hyphen);
  const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(hyphen, "style-name"))!;
  const properties = style.children.find(node => node.localName === "text-properties");
  assert.equal((properties && attr(properties, "font-weight")) ?? "normal", formatting.includes("<w:b/>") ? "bold" : "normal");
  if (formatting.includes("<w:lang") && character === "\u00ad") {
    assert.equal(attr(properties!, "language"), "en");
    assert.equal(attr(properties!, "country"), "US");
  }
}
// Empty run elements retain the same editable text and style as Unicode input.
for (const table of [false, true]) for (const narrow of [false, true]) for (const formatting of ["", '<w:b/><w:lang w:val="en-US"/>']) {
  for (const [character, expected] of [["<w:softHyphen/>", "\u00ad"], ["<w:t>\u00ad</w:t>", "\u00ad"], ["<w:noBreakHyphen/>", "\u2011"], ["<w:t>-</w:t>", "-"]]) it(`retains body hyphen ${table} ${narrow} ${formatting} ${character}`, async () => {
    const input = fixture(formatting, character, table, narrow), original = input.slice(), files = new Map([["/source.docx", input]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    check(files.get("/source.odt")!, formatting, expected);
    assert.deepEqual(input, original);
  });
}
for (const mode of ["success", "command", "input limit", "output limit", "storage", "publish", "cancel"] as const) it(`bounds body soft hyphen ODT I/O and cleans up on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), saved = encode("previous");
  const input = fixture();
  const source = mode === "storage" || mode === "success" ? createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(input)), "word/padding.bin": new Uint8Array(9 * 1024 * 1024)}) : input;
  await writeFuseFile(fs, "/source.docx", source); await writeFuseFile(fs, "/source.odt", saved);
  const handles = new Set<unknown>();
  let created = 0, closed = 0, chunks = 0;
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<typeof fs.createAnonymous>>) => {
      const entry = await target.createAnonymous!(...args); created++; handles.add(entry.fh); return entry;
    };
    if (key === "release") return async (...args: Parameters<typeof fs.release>) => {
      if (handles.delete(args[1])) closed++;
      return target.release(...args);
    };
    if (key === "write" && mode === "storage") return async () => {throw failure;};
    if (key === "publish") return async (parent: Parameters<NonNullable<typeof fs.publish>>[0], name: Uint8Array, source: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof fs.publish>>[3]) => {
      if (mode === "publish") throw failure;
      return target.publish!(parent, name, (async function* () {
        for await (const bytes of source) {
          chunks++; assert.ok(bytes.length <= 16384);
          if (mode === "cancel") controller.abort(failure);
          yield bytes;
        }
      })(), options);
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  const operation = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: filesystem,
    ...createCommandArguments(["--convert-to", "odt", "/source.docx"]), signal: controller.signal, stdin: toByteSource(""),
    stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}
  }) : runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem, signal: controller.signal,
    limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {},
    stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}
  });
  if (mode === "success" || mode === "command") {
    assert.equal((await operation).exitCode, 0);
    assert.ok(chunks > 0);
    check(await readFuseFile(fs, "/source.odt"));
  } else {
    await assert.rejects(async () => await operation, error => mode === "input limit" || mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved);
  }
  assert.deepEqual(await readFuseFile(fs, "/source.docx"), source);
  if (mode === "storage" || mode === "success") assert.ok(created > 0);
  assert.equal(closed, created);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  await fs.destroy();
});
