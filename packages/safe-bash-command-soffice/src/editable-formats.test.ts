import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const odp = createStoredZipArchive({
  mimetype: encode("application/vnd.oasis.opendocument.presentation"),
  "content.xml": encode('<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:presentation><draw:page draw:name="First"><draw:frame><draw:text-box><text:p>Hello 世界</text:p></draw:text-box></draw:frame></draw:page><draw:page draw:name="Second"><draw:frame><draw:text-box><text:p>Next slide</text:p></draw:text-box></draw:frame></draw:page></office:presentation></office:body></office:document-content>')
});

// LibreOffice's documented export-filter contract: these are editable formats,
// not aliases for text files with a different suffix. Generated packages were
// independently opened with LibreOffice WASM 24.8 (@matbee 2.7.2); document
// paragraphs and two-slide order matched, and every spreadsheet rendered 3.
for (const spec of ["xls:MS Excel 97", "ods:calc8", "fods:OpenDocument Spreadsheet Flat XML", "xlsx:Calc Office Open XML"]) {
  test(`CSV exports typed cells to ${spec}`, async () => {
    const source = encode("item,qty\nwidget,3\n"), files = new Map([["/book.csv", source]]);
    const format = spec.split(":")[0]!;
    const result = await runSofficeCli(["--convert-to", spec, "--outdir", "/export", "/book.csv"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.match(result.stdout, new RegExp(`convert /book.csv -> /export/book.${format} using filter : `));
    assert.deepEqual(files.get("/book.csv"), source);
    const output = files.get(`/export/book.${format}`)!;
    if (format === "xls") assert.deepEqual([...output.subarray(0, 8)], [208, 207, 17, 224, 161, 177, 26, 225]);
    else if (format === "fods") {
      const xml = decode(output);
      assert.equal(parseXml(xml).localName, "document");
      assert.ok(xml.includes('office:value="3"'));
    } else assert.ok(readZipArchiveEntries(output).has(format === "ods" ? "content.xml" : "xl/workbook.xml"));
    const back = await runSofficeCli(["--convert-to", "csv", "--outdir", "/roundtrip", `/export/book.${format}`], files);
    assert.equal(back.exitCode, 0, back.stderr);
    assert.equal(decode(files.get("/roundtrip/book.csv")!), "item,qty\nwidget,3\n");
  });
}

for (const spec of ["odt:writer8", "doc:MS Word 97", "docx:Office Open XML Text"]) {
  test(`plain Unicode paragraphs export to ${spec}`, async () => {
    const source = encode("Hello 世界\nSecond paragraph\n"), files = new Map([["/note.txt", source]]);
    const format = spec.split(":")[0]!;
    const result = await runSofficeCli(["--convert-to", spec, "/note.txt"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const bytes = files.get(`/note.${format}`)!;
    if (format === "doc") assert.deepEqual([...bytes.subarray(0, 8)], [208, 207, 17, 224, 161, 177, 26, 225]);
    else assert.ok(readZipArchiveEntries(bytes).has(format === "odt" ? "content.xml" : "word/document.xml"));
    if (format === "odt") {
      assert.equal((await runSofficeCli(["--convert-to", "odt", "--outdir", "/copy", "/note.odt"], files)).exitCode, 0);
      assert.deepEqual(files.get("/copy/note.odt"), bytes);
    }
    const back = await runSofficeCli(["--convert-to", "txt", "--outdir", "/roundtrip", `/note.${format}`], files);
    assert.equal(back.exitCode, 0, back.stderr);
    assert.equal(decode(files.get("/roundtrip/note.txt")!).trim(), "Hello 世界\nSecond paragraph");
    assert.deepEqual(files.get("/note.txt"), source);
  });
}

test("ODP and PPTX export editable slides in order", async () => {
  const files = new Map([["/slides.odp", odp]]);
  for (const [input, spec, output] of [["/slides.odp", "pptx:Impress MS PowerPoint 2007 XML", "/slides.pptx"], ["/slides.pptx", "odp:impress8", "/slides.odp"]]) {
    const result = await runSofficeCli(["--convert-to", spec!, input!], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const entries = readZipArchiveEntries(files.get(output!)!);
    if (output!.endsWith(".pptx")) {
      assert.ok(entries.has("ppt/presentation.xml"));
      assert.equal([...entries.keys()].filter(name => name.startsWith("ppt/slides/slide") && name.endsWith(".xml")).length, 2);
    } else {
      assert.equal(decode(entries.get("mimetype")!), "application/vnd.oasis.opendocument.presentation");
      assert.ok(decode(entries.get("content.xml")!).includes("draw:page"));
      assert.ok(decode(entries.get("content.xml")!).includes('draw:fill="none"'));
    }
    const text = await runSofficeCli(["--cat", output!], files);
    assert.equal(text.exitCode, 0, text.stderr);
    assert.ok(text.stdout.indexOf("Hello 世界") >= 0, `${output}: ${text.stdout}`);
    assert.ok(text.stdout.indexOf("Next slide") > text.stdout.indexOf("Hello 世界"));
  }
});

for (const [options, expected] of [["UTF8,LF", encode("\uFEFFHello 世界\nNext\n")], ["UNICODE,CRLF", new Uint8Array(Buffer.from("\uFEFFHello 世界\r\nNext\r\n", "utf16le"))]] as const) {
  test(`Text (encoded) honors ${options} through the command`, async () => {
    const fs = createMemoryFuseFileSystem(), source = encode("Hello 世界\nNext\n");
    await writeFuseFile(fs, "/note.txt", source);
    let stderr = "";
    const result = await createSofficeCommand().execute({ command: "soffice", ...createCommandArguments(["--convert-to", `txt:Text (encoded):${options}`, "--outdir", "/export", "/note.txt"]), fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decode(bytes); } } });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/export/note.txt"), expected);
    assert.deepEqual(await readFuseFile(fs, "/note.txt"), source);
  });
}

for (const [name, source, spec] of [
  ["book.csv", encode("a,b\n1,2\n"), "xls:MS Excel 97"],
  ["note.txt", encode("hello"), "doc:MS Word 97"],
  ["slides.odp", odp, "pptx:Impress MS PowerPoint 2007 XML"]
] as const) test(`command enforces limits and cancellation before replacing ${spec}`, async () => {
  for (const limit of ["maxInputBytes", "maxOutputBytes", "abort"] as const) {
    const fs = createMemoryFuseFileSystem(), format = spec.split(":")[0]!, output = `/existing.${format}`;
    await writeFuseFile(fs, `/existing.${name.split(".")[1]}`, source);
    await writeFuseFile(fs, output, encode("KEEP"));
    const controller = new AbortController();
    if (limit === "abort") controller.abort();
    await assert.rejects(async () => createSofficeCommand({ limits: limit === "abort" ? {} : { [limit]: 1 } }).execute({
      command: "soffice", ...createCommandArguments(["--convert-to", spec, `/existing.${name.split(".")[1]}`]),
      fs, cwd: "/", env: {}, signal: controller.signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} }
    }), limit === "abort" ? /abort/i : /limit/i);
    assert.equal(decode(await readFuseFile(fs, output)), "KEEP");
    assert.deepEqual(await readFuseFile(fs, `/existing.${name.split(".")[1]}`), source);
  }
});

test("invalid encoded-text options preserve the destination", async () => {
  const files = new Map([["/note.txt", encode("hello")], ["/out/note.txt", encode("KEEP")]]), before = new Map(files);
  const result = await runSofficeCli(["--convert-to", "txt:Text (encoded):unknown,LF", "--outdir", "/out", "/note.txt"], files);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /Unsupported Text \(encoded\)/);
  assert.deepEqual(files, before);
});

for (const [name, source] of [["note.html", encode("<p>Hello world</p><p>Next</p>")], ["note.rtf", encode("{\\rtf1\\ansi Hello world\\par Next\\par}")]] as const) {
  test(`${name} exports ODT paragraphs`, async () => {
    const files = new Map([[`/${name}`, source]]);
    const result = await runSofficeCli(["--convert-to", "odt", `/${name}`], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const back = await runSofficeCli(["--convert-to", "txt", "/note.odt"], files);
    assert.equal(back.exitCode, 0, back.stderr);
    assert.equal(decode(files.get("/note.txt")!).trim(), "Hello world\nNext");
  });
}
