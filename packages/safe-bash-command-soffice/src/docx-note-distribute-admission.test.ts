import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {openRetainedXml} from "@poe-code/office-xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync} from "./index.js";
import {validateNoteElement} from "./docx-footnotes.js";
import {OfficeXml} from "./retained-office-xml.js";
import {retainDocxParagraphProperties} from "./retained-docx-paragraph-properties.js";
import reference from "./fixtures/docx-note-distribute-admission/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const fixture = async (kind: string, inherited = false) => new Uint8Array(await readFile(new URL(
  `./fixtures/docx-note-distribute-admission/story-alignment-${kind}-Courier-New-${inherited ? "inherited-" : ""}distribute.docx`, import.meta.url)));

async function convert(input: Uint8Array, format: string, route: "command" | "sync") {
  const fs = createMemoryFuseFileSystem(), original = input.slice(), files = new Map([["/input.docx", input]]);
  const args = ["--headless", "--convert-to", format, "/input.docx"];
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return route === "sync" ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}

function normalizeNoteIds(node: XmlElement): XmlElement {
  // Generated endnote IDs use source offsets, which differ with style inheritance.
  const content = node.content.map(child => child.kind === "element" ? normalizeNoteIds(child) : child);
  return {...node, content, children: content.filter(child => child.kind === "element"),
    attributes: node.attributes.map(attribute => node.localName === "note" && attribute.localName === "id"
      ? {...attribute, value: "note"} : attribute)};
}

// Recorded WASM conversions admit all six cases. Compare direct and inherited
// outputs without claiming the separate distributed-layout/serialization gaps.
for (const {kind, format, ok} of reference.conversions)
it(`admits recorded ${kind} distributed alignment for ${format} and matches inherited output`, async () => {
  assert.equal(ok, true);
  const direct = await convert(await fixture(kind), format, "command");
  const inherited = await convert(await fixture(kind, true), format, "command");
  if (format === "pdf") {
    const actual = PdfDocument.load(direct), expected = PdfDocument.load(inherited);
    assert.equal(actual.pageCount, expected.pageCount);
    for (let page = 0; page < actual.pageCount; page++)
      assert.deepEqual(actual.getPage(page).evaluateDisplayList(), expected.getPage(page).evaluateDisplayList());
    const text = actual.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join("");
    assert.ok(text.includes("Alpha beta gamma delta"), text);
    assert.ok(text.includes("Reset"), text);
  } else if (format === "odt") {
    const actual = readZipArchiveEntries(direct), expected = readZipArchiveEntries(inherited);
    assert.deepEqual([...actual.keys()], [...expected.keys()]);
    for (const [name, bytes] of actual) {
      if (name !== "content.xml") {assert.deepEqual(bytes, expected.get(name)); continue;}
      const content = parseXml(decode(bytes)), control = parseXml(decode(expected.get(name)!));
      assert.deepEqual(normalizeNoteIds(content), normalizeNoteIds(control));
    }
  } else assert.deepEqual(direct, inherited);
});

for (const kind of ["footnote", "endnote"] as const) {
  it(`admits direct ${kind} distributed alignment through the synchronous parser`, async () => {
    const direct = await convert(await fixture(kind), "pdf", "sync");
    const inherited = await convert(await fixture(kind, true), "pdf", "sync");
    assert.deepEqual(PdfDocument.load(direct).getPage(0).evaluateDisplayList(), PdfDocument.load(inherited).getPage(0).evaluateDisplayList());
  });

  it(`retains resolved ${kind} distributed metadata and the direct left reset`, async () => {
    const fs = createMemoryFuseFileSystem(), context = {fs, cwd: "/", env: {}, signal: new AbortController().signal};
    const storage = new PagedStorage(context);
    try {
      for (const inherited of [false, true]) {
        const entries = readZipArchiveEntries(await fixture(kind, inherited));
        const notes = await openRetainedXml(toByteSource(entries.get(`word/${kind}s.xml`)!), {signal: context.signal, workingStorage: {fs, directory: "/"}});
        const styles = await openRetainedXml(toByteSource(entries.get("word/styles.xml")!), {signal: context.signal, workingStorage: {fs, directory: "/"}});
        try {
          const xml = new OfficeXml(notes, storage, context.signal), styleXml = new OfficeXml(styles, storage, context.signal);
          await xml.retain(); await styleXml.retain();
          const properties = await retainDocxParagraphProperties(xml, styleXml, storage, context, true);
          const alignments = [];
          for await (const paragraph of xml.elements(0, xml.count, ["p"]))
            alignments.push(await properties.alignments.get(BigInt(paragraph.first)));
          assert.deepEqual(alignments.slice(-4), [undefined, 4n, undefined, 4n]);
        } finally {await notes.close(); await styles.close();}
      }
    } finally {await storage.close(); await fs.destroy();}
  });

  it(`keeps ${kind} alignment validation narrow`, () => {
    for (const alignment of ["left", "center", "right", "both", "distribute"])
      assert.doesNotThrow(() => validateNoteElement("jc", kind, alignment));
    for (const alignment of [undefined, "", "invalid", "distributeSpace", "thaiDistribute", "start", "end"])
      assert.throws(() => validateNoteElement("jc", kind, alignment), {message: `Unsupported DOCX ${kind} content: jc`});
    assert.throws(() => validateNoteElement("tbl", kind), {message: `Unsupported DOCX ${kind} content: tbl`});
  });

  for (const failure of ["invalid alignment", "input limit", "output limit", "cancel publication"] as const)
  it(`preserves ${kind} source and previous output on ${failure}`, async () => {
    let input: Uint8Array = await fixture(kind);
    if (failure === "invalid alignment") {
      const entries = readZipArchiveEntries(input), name = `word/${kind}s.xml`;
      entries.set(name, encode(decode(entries.get(name)!).replace('w:val="distribute"', 'w:val="invalid"')));
      input = createStoredZipArchive(Object.fromEntries(entries));
    }
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("previous PDF");
    let stderr = "";
    try {
      await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
      const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
      const operation = async () => command.execute({command: "soffice", cwd: "/", env: {},
        fs: {...fs, async publish(...args) {if (failure === "cancel publication") controller.abort(); return fs.publish!(...args);}},
        ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += decode(bytes);}}
      });
      if (failure === "invalid alignment") {
        assert.equal((await operation()).exitCode, 1);
        assert.ok(stderr.includes(`Unsupported DOCX ${kind} content: jc`), stderr);
      } else await assert.rejects(operation, error => error instanceof Error &&
        (failure === "cancel publication" ? error.name === "AbortError" : error.message.includes("limit")));
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    } finally {await fs.destroy();}
  });
}
