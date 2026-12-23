import assert from "node:assert/strict";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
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
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function document(border: string): Uint8Array {
  const paragraphs = ["First paragraph.", "Following paragraph."].map((text, index) =>
    `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="360" w:lineRule="exact"/><w:widowControl w:val="0"/>${index === 0 && border ? `<w:pBdr><w:bottom ${border}/></w:pBdr>` : ""}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`).join("");
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:body></w:document>`)});
}
function inspect(output: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true}))];
  const paragraphs = nodes.filter(node => node.localName === "p");
  assert.deepEqual(paragraphs.map(text), ["First paragraph.", "Following paragraph."]);
  return paragraphs.map(paragraph => {
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(paragraph, "style-name"))!;
    const properties = style.children.find(node => node.localName === "paragraph-properties")!;
    assert.equal(attr(properties, "line-height"), "18pt");
    assert.equal(attr(properties, "margin-bottom"), "0pt");
    for (const edge of ["top", "left", "right"]) assert.equal(attr(properties, `border-${edge}`), undefined);
    return [attr(properties, "border-bottom"), attr(properties, "padding-bottom")];
  });
}

// LibreOffice WASM 2.7.2 records solid bottom borders and their distance as
// fo:border-bottom and fo:padding-bottom; its 2pt border rounds to 2.01pt.
for (const [name, border, expected, padding] of [
  ["absent", "", undefined, undefined],
  ["omitted size", 'w:val="single" w:color="000000" w:space="0"', "0.5pt solid #000000", "0pt"],
  ["none", 'w:val="none" w:sz="8" w:color="000000" w:space="8"', undefined, undefined],
  ["nil", 'w:val="nil" w:sz="8" w:color="000000" w:space="8"', undefined, undefined],
  ["black 1pt", 'w:val="single" w:sz="8" w:color="000000" w:space="0"', "1pt solid #000000", "0pt"],
  ["red 2pt", 'w:val="single" w:sz="16" w:color="FF0000" w:space="0"', "2pt solid #ff0000", "0pt"],
  ["blue 3pt", 'w:val="single" w:sz="24" w:color="0000FF" w:space="0"', "3pt solid #0000ff", "0pt"],
  ["black 1pt with 4pt distance", 'w:val="single" w:sz="8" w:color="000000" w:space="4"', "1pt solid #000000", "4pt"],
  ["red 2pt with 8pt distance", 'w:val="single" w:sz="16" w:color="FF0000" w:space="8"', "2pt solid #ff0000", "8pt"],
] as const) it(`exports the paragraph bottom border (${name}) without affecting the following paragraph`, async () => {
  const input = document(border), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/source.odt")!;
  assert.deepEqual(inspect(output), [[expected, padding], [undefined, undefined]]);
  assert.deepEqual(input, original);
});

for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage"] as const) it(`keeps bottom-border export bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document('w:val="single" w:sz="16" w:color="FF0000" w:space="8"'), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('fo:border-bottom="2pt solid #ff0000"')) {
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {
      filesystem: fs, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, signal: controller.signal, ...io
    });
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      assert.deepEqual(inspect(await readFuseFile(backing, "/source.odt")), [["2pt solid #ff0000", "8pt"], [undefined, undefined]]);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "cancel" || mode === "cancel storage" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
