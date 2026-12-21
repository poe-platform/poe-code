import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { OdtDocxParts } from "./retained-odt-docx-parts.js";
import { retainOdtText } from "./retained-odt.js";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/odt-docx-empty-paragraphs.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const inputs = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/odt-docx-empty-paragraphs.zip", import.meta.url))));
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;
const paragraphText = (p: XmlElement) => [...elements(p)].filter(n => n.localName === "t").map(n => n.text).join("");
const document = (body: string) => createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><office:body><office:text>${body}</office:text></office:body></office:document-content>`)});
async function convert(source: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", source);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.odt"]);
    const root = parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/input.docx")).get("word/document.xml")));
    return root.children.find(n => n.localName === "body")!;
  } finally {await fs.destroy();}
}

for (const sample of recorded.cases) it(`preserves recorded WASM empty body paragraphs: ${sample.name}`, async () => {
  const source = inputs.get(sample.name + ".odt")!;
  assert.equal(createHash("sha256").update(source).digest("hex"), sample.inputSha256);
  const body = await convert(source);
  const paragraphs = body.children.filter(n => n.localName === "p");
  assert.deepEqual(paragraphs.map(paragraphText), sample.paragraphs.map(p => p.text));
  for (const [index, p] of paragraphs.entries()) {
    const expected = sample.paragraphs[index]!;
    const properties = p.children.find(n => n.localName === "pPr");
    const spacing = properties?.children.find(n => n.localName === "spacing");
    assert.equal(attribute(spacing, "before"), String(expected.before));
    assert.equal(attribute(spacing, "after"), String(expected.after));
    const mark = properties?.children.find(n => n.localName === "rPr");
    assert.equal(Number(attribute(mark?.children.find(n => n.localName === "sz"), "val")) / 2, expected.size, "paragraph-mark size");
    for (const run of p.children.filter(n => n.localName === "r")) {
      const props = run.children.find(n => n.localName === "rPr");
      assert.equal(attribute(props?.children.find(n => n.localName === "rFonts"), "ascii"), expected.font);
      assert.equal(Number(attribute(props?.children.find(n => n.localName === "sz"), "val")) / 2, expected.size);
      assert.equal(attribute(props?.children.find(n => n.localName === "color"), "val"), "3466A3");
    }
  }
});

for (const mode of ["selfclosing", "explicit"]) for (const [position, text] of Object.entries({
  leading: ["", "First", "Last"], middle: ["First", "", "Last"], trailing: ["First", "Last", ""],
  consecutive: ["First", "", "", "Last"], none: ["First", "Last"], only: ["", ""]
})) it(`preserves unstyled ${mode} ${position} paragraphs without inventing nodes`, async () => {
  const source = document(text.map(value => !value && mode === "selfclosing" ? "<text:p/>" : `<text:p>${value}</text:p>`).join(""));
  const body = await convert(source);
  assert.deepEqual(body.children.filter(n => n.localName === "p").map(paragraphText), text);
});

it("keeps headings and tables in order around ordinary empty paragraphs", async () => {
  const body = await convert(document('<text:h text:outline-level="3">Heading</text:h><text:p/><table:table/><table:table><table:table-row><table:table-cell><text:p>Cell</text:p></table:table-cell></table:table-row></table:table><text:p/><text:p>Last</text:p>'));
  assert.deepEqual(body.children.map(n => n.localName), ["p", "p", "tbl", "p", "p"]);
  assert.deepEqual([...elements(body)].filter(n => n.localName === "p").map(paragraphText), ["Heading", "", "Cell", "", "Last"]);
  assert.equal(attribute([...elements(body.children[0]!)].find(n => n.localName === "outlineLvl"), "val"), "2");
  assert.equal([...elements(body)].filter(n => n.localName === "outlineLvl").length, 1);
});

for (const mode of ["success", "output-limit", "cancel", "write", "finish"] as const) it(`bounds empty-paragraph IO and retires staging on ${mode}`, async () => {
  const source = document('<text:p>First</text:p>' + '<text:p/>'.repeat(512) + '<text:p>Last</text:p>');
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const previous = encode("previous DOCX"), scratch = new Set<unknown>();
  let opened = 0, closed = 0, published = 0, largestRead = 0, largestWrite = 0;
  try {
    await writeFuseFile(fs, "/input.odt", source);
    await writeFuseFile(fs, "/input.docx", previous);
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "createAnonymous") return async (...args: Parameters<NonNullable<typeof target.createAnonymous>>) => {
        const entry = await target.createAnonymous!(...args); opened++; scratch.add(entry.fh); return entry;
      };
      if (key === "release") return async (...args: Parameters<typeof target.release>) => {
        if (scratch.delete(args[1])) closed++;
        return target.release(...args);
      };
      if (key === "read") return async (...args: Parameters<typeof target.read>) => {
        largestRead = Math.max(largestRead, args[3]); assert.ok(args[3] <= 16384); return target.read(...args);
      };
      if (key === "write") return async (...args: Parameters<NonNullable<typeof target.write>>) => {
        largestWrite = Math.max(largestWrite, args[3].length); assert.ok(args[3].length <= 16384); return target.write!(...args);
      };
      if (key === "publish") return async (parent: Parameters<NonNullable<typeof target.publish>>[0], name: Uint8Array, chunks: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof target.publish>>[3]) => {
        published++;
        const output = (async function* () {
          for await (const bytes of chunks) {
            assert.ok(bytes.length <= 16384);
            if (mode === "write") throw failure;
            if (mode === "cancel") controller.abort(failure);
            yield bytes;
          }
          if (mode === "finish") throw failure;
        })();
        return target.publish!(parent, name, output, options);
      };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    }});
    if (mode === "success") {
      const context = {fs: filesystem, cwd: "/", env: {}, signal: controller.signal};
      const storage = new PagedStorage(context, 1);
      try {
        const position = await storage.append(source);
        const output = await retainOdtText(storage, {position, size: source.length}, context, {docx: new OdtDocxParts(storage, controller.signal)});
        let xml = "";
        for (let offset = 0; offset < output.size; offset += 16384) {
          xml += new TextDecoder().decode(await storage.read(output.position + offset, Math.min(16384, output.size - offset)));
        }
        assert.deepEqual([...elements(parseXml(xml))].filter(n => n.localName === "p").map(paragraphText), ["First", ...Array<string>(512).fill(""), "Last"]);
      } finally {await storage.close();}
      assert.ok(opened > 0 && largestWrite > 0);
    } else {
      const execution = runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {
        filesystem, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 100} : {},
        stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
      });
      await assert.rejects(execution, error => mode === "output-limit" ? error instanceof RangeError : error === failure);
      assert.equal(published, mode === "output-limit" ? 0 : 1);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.ok(largestRead > 0);
    assert.equal(closed, opened); assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});

it("uses the same paragraph metadata for self-closing and explicit ordinary empties", async () => {
  const source = createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="P" style:family="paragraph"><style:paragraph-properties fo:text-align="right" fo:margin-top="3pt" fo:margin-bottom="6pt" fo:margin-left="12pt" fo:margin-right="9pt" fo:text-indent="-2pt" fo:break-before="page"/><style:text-properties fo:font-family="Courier New" fo:font-size="18pt"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="P"/><text:p text:style-name="P"></text:p><text:p>Last</text:p></office:text></office:body></office:document-content>`)});
  const paragraphs = (await convert(source)).children.filter(n => n.localName === "p");
  assert.deepEqual(paragraphs.map(paragraphText), ["", "", "Last"]);
  const properties = paragraphs.map(p => p.children.find(n => n.localName === "pPr")!);
  assert.deepEqual(properties[0], properties[1]);
  const nodes = properties[0]!.children;
  assert.equal(attribute(nodes.find(n => n.localName === "jc"), "val"), "right");
  assert.equal(attribute(nodes.find(n => n.localName === "spacing"), "before"), "60");
  assert.equal(attribute(nodes.find(n => n.localName === "spacing"), "after"), "120");
  assert.deepEqual(["left", "right", "hanging"].map(name => attribute(nodes.find(n => n.localName === "ind"), name)), ["240", "180", "40"]);
  assert.ok(nodes.some(n => n.localName === "pageBreakBefore"));
  assert.equal(properties[2]!.children.some(n => n.localName === "pageBreakBefore" || n.localName === "keepNext"), false);
});
