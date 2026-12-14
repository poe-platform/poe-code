import assert from "node:assert/strict";
import {parseDocxStories} from "./docx-stories.js";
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

function fixture(kind: "header" | "footer", formatting = "", character = "<w:noBreakHyphen/>") {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${w}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr><w:${kind}Reference w:type="default" r:id="story"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/></Relationships>`),
    [`word/${kind}.xml`]: encode(`<w:${kind === "header" ? "hdr" : "ftr"} xmlns:w="${w}"><w:p><w:r><w:rPr>${formatting}</w:rPr><w:t>Alpha</w:t>${character}<w:t>Beta</w:t></w:r><w:r><w:t>After</w:t></w:r></w:p></w:${kind === "header" ? "hdr" : "ftr"}>`)
  });
}
function check(output: Uint8Array, formatting = "", character = "\u2011", kind = "header") {
  const parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))];
  const note = nodes.find(node => node.localName === kind)!;
  assert.equal(text(note), `Alpha${character}BetaAfter`);
  const spans = [...elements(note)].filter(node => node.localName === "span");
  const hyphen = spans.find(node => text(node).includes(character))!;
  assert.ok(hyphen);
  const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(hyphen, "style-name"))!;
  const properties = style.children.find(node => node.localName === "text-properties")!;
  assert.equal(attr(properties, "font-weight"), formatting.includes("<w:b/>") ? "bold" : "normal");
  if (formatting.includes("<w:i/>")) {
    assert.equal(attr(properties, "font-style"), "italic");
    assert.equal(attr(properties, "color"), "#123456");
  }
}
// Empty hyphen elements retain the same editable text and style as Unicode input.
for (const kind of ["header", "footer"] as const) for (const formatting of ["", "<w:b/>", '<w:i/><w:color w:val="123456"/>']) {
  for (const [character, expected] of [["<w:softHyphen/>", "\u00ad"], ["<w:t>\u00ad</w:t>", "\u00ad"], ["<w:noBreakHyphen/>", "\u2011"], ["<w:t>\u2011</w:t>", "\u2011"], ["<w:t>-</w:t>", "-"], ["", ""]] as const) it(`retains ${kind} hyphen ${formatting} ${character}`, async () => {
    const input = fixture(kind, formatting, character), original = input.slice(), files = new Map([["/source.docx", input]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    check(files.get("/source.odt")!, formatting, expected, kind);
    assert.deepEqual(input, original);
  });
}
for (const kind of ["header", "footer"] as const) for (const mode of ["success", "command", "input limit", "output limit", "storage", "publish", "cancel"] as const) it(`bounds ${kind} hyphen ODT I/O and cleans up on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), saved = encode("previous");
  const input = fixture(kind, "", "<w:softHyphen/>");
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
    check(await readFuseFile(fs, "/source.odt"), "", "\u00ad", kind);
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

for (const kind of ["header", "footer"] as const) for (const formatting of ["", "<w:b/>"]) for (const [character, expected] of [["<w:noBreakHyphen/>", "\u2011"], ["<w:softHyphen/>", "\u00ad"]] as const) it(`reads buffered ${kind} hyphen ${formatting} ${character}`, () => {
  const entries = readZipArchiveEntries(fixture(kind, formatting, character));
  const stories = parseDocxStories(parseXml(decode(entries.get("word/document.xml"))), entries, 612, 792)!;
  const runs = stories[0]![kind].filter(part => "text" in part);
  assert.equal(runs.map(part => part.text).join(""), `Alpha${expected}BetaAfter\n`);
  const run = runs.find(part => part.text.includes(expected))!;
  assert.equal(Boolean(run.bold), formatting === "<w:b/>");
});
