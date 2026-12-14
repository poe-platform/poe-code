import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  assert.equal(decode(parts.get("mimetype")), "application/vnd.oasis.opendocument.text");
  const header = new DataView(output.buffer, output.byteOffset);
  assert.equal(header.getUint16(8, true), 0);
  assert.equal(header.getUint16(28, true), 0);
  assert.equal(decode(output.subarray(30, 38)), "mimetype");
  const content = [...elements(parseXml(decode(parts.get("content.xml"))))];
  const styles = [...elements(parseXml(decode(parts.get("styles.xml"))))];
  const manifest = [...elements(parseXml(decode(parts.get("META-INF/manifest.xml"))))];
  for (const node of manifest.filter(node => node.localName === "file-entry")) {
    const path = attr(node, "full-path")!;
    if (path !== "/") assert.ok(parts.has(path), path);
  }
  for (const node of [...content, ...styles]) {
    const name = attr(node, "style-name");
    if (name) assert.ok([...content, ...styles].some(style => attr(style, "name") === name), name);
  }
  return content;
}

for (const kind of ["footnote", "endnote"] as const) for (const name of ["one-cell", "two-cells", "body-and-cell"] as const) {
const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-table-${kind}/${name}.docx`, import.meta.url)));
for (const route of ["async", "file", "command"] as const) it(`retains linked table ${kind}s: ${name} (${route})`, async () => {
  const fs = createMemoryFuseFileSystem(), saved = encode("previous"), original = input.slice();
  const files = new Map([["/source.docx", input], ["/source.odt", saved]]);
  await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", saved);
  const args = ["--headless", "--convert-to", "odt", "/source.docx"];
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
  const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
  });
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "");
  assert.deepEqual(route === "async" ? files.get("/source.docx") : await readFuseFile(fs, "/source.docx"), original);
  const content = inspect(route === "async" ? files.get("/source.odt")! : await readFuseFile(fs, "/source.odt"));
  const notes = content.filter(node => node.localName === "note");
  assert.equal(notes.length, name === "one-cell" ? 1 : 2);
  assert.equal(new Set(notes.map(node => attr(node, "id"))).size, notes.length);
  assert.deepEqual(notes.map(node => attr(node, "note-class")), notes.map(() => kind));
  assert.deepEqual(notes.map(node => node.children[0]!.text), (kind === "footnote" ? ["1", "2"] : ["i", "ii"]).slice(0, notes.length));
  assert.deepEqual(notes.map(node => [...elements(node.children[1]!)].map(node => node.text).join("")), [kind === "footnote" ? "FOOTNOTEMARKER" : "ENDNOTEMARKER", "SECONDNOTE"].slice(0, notes.length));
  const cells = content.filter(node => node.localName === "table-cell");
  const cellNotes = cells.map(cell => [...elements(cell)].filter(node => node.localName === "note"));
  assert.deepEqual(cellNotes, name === "two-cells" ? [[notes[0]], [notes[1]]] : [[notes[name === "body-and-cell" ? 1 : 0]]]);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
});
}

for (const kind of ["footnote", "endnote"] as const) {
const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-table-${kind}/one-cell.docx`, import.meta.url)));
for (const mode of ["success", "input limit", "output limit", "storage", "publish", "cancel"] as const) it(`bounds table ${kind} ODT I/O and retires storage on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), saved = encode("previous");
  // Exceed the retained store's 8 MiB cache without adding layout work.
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
  const operation = runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem, signal: controller.signal,
    limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {},
    stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}
  });
  if (mode === "success") {
    assert.equal((await operation).exitCode, 0);
    assert.ok(chunks > 0);
    assert.equal(inspect(await readFuseFile(fs, "/source.odt")).filter(node => node.localName === "note").length, 1);
  } else {
    await assert.rejects(operation, error => mode === "input limit" || mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved);
  }
  assert.deepEqual(await readFuseFile(fs, "/source.docx"), source);
  if (mode === "storage" || mode === "success") assert.ok(created > 0);
  assert.equal(closed, created);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
});

}

function tableDocument(kind: "footnote" | "endnote", separate: boolean, duplicate = false, custom = false) {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const anchor = (id: number) => `<w:r><w:t>Before${id}</w:t><w:${kind}Reference w:id="${id}"${custom && id === 7 ? ' w:customMarkFollows="1"' : ""}/>${custom && id === 7 ? '<w:t>*†</w:t>' : ""}</w:r><w:r><w:t>After${id}</w:t></w:r>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${w}"><w:body><w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:p>${anchor(7)}${separate ? "</w:p><w:p>" : ""}${anchor(duplicate ? 7 : 4)}</w:p></w:tc></w:tr></w:tbl><w:p>${anchor(9)}</w:p></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`),
    [`word/${kind}s.xml`]: encode(`<w:${kind}s xmlns:w="${w}">${[4, 9, 7].map(id => `<w:${kind} w:id="${id}"><w:p><w:r><w:${kind}Ref/><w:t>Note${id}</w:t></w:r></w:p></w:${kind}>`).join("")}</w:${kind}s>`)
  });
}

for (const kind of ["footnote", "endnote"] as const) for (const separate of [false, true]) for (const custom of [false, true]) it(`keeps ${kind} table anchor order across paragraphs and following body text (separate=${separate}, custom=${custom})`, async () => {
  const files = new Map([["/source.docx", tableDocument(kind, separate, false, custom)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const content = inspect(files.get("/source.odt")!);
  const notes = content.filter(node => node.localName === "note");
  assert.deepEqual(notes.map(note => note.children[0]!.text), custom ? ["*†", ...(kind === "footnote" ? ["1", "2"] : ["i", "ii"])] : kind === "footnote" ? ["1", "2", "3"] : ["i", "ii", "iii"]);
  assert.deepEqual(notes.map(note => [...elements(note.children[1]!)].map(node => node.text).join("")), ["Note7", "Note4", "Note9"]);
  assert.equal(new Set(notes.map(note => attr(note, "id"))).size, 3);
  const cell = content.find(node => node.localName === "table-cell")!;
  assert.equal(cell.children.length, separate ? 2 : 1);
  assert.deepEqual([...elements(cell)].filter(node => node.localName === "note"), notes.slice(0, 2));
});

for (const [kind, format, duplicate] of [["footnote", "pdf", false], ["footnote", "rtf", false], ["endnote", "pdf", false], ["endnote", "rtf", false], ["footnote", "odt", true]] as const)
it(`rejects unsupported table notes atomically (${kind}, ${format}, duplicate=${duplicate})`, async () => {
  const input = tableDocument(kind, false, duplicate), original = input.slice(), saved = encode("previous");
  const files = new Map([["/source.docx", input], [`/source.${format}`, saved]]);
  const result = await runSofficeCli(["--convert-to", format, "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes(`Unsupported DOCX ${kind} ${duplicate ? "reference" : "in table"}`), result.stderr);
  assert.deepEqual(files.get(`/source.${format}`), saved);
  assert.deepEqual(files.get("/source.docx"), original);
});
