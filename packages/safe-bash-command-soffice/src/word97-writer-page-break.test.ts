import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {defaultSsconvertLimits} from "@poe-code/spreadsheet-engine";
import {readCfb} from "@poe-code/spreadsheet-format-xls/biff-binary";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import type {DocBlock} from "./html.js";
import {writeWord97} from "./word97-writer.js";

const signal = new AbortController().signal;
const encode = (text: string) => new TextEncoder().encode(text);
const target = "Target paragraph with ordinary words. ".repeat(5).trimEnd();
function input(properties = "<w:pageBreakBefore/>", styles = "") {
  const paragraph = (text: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="24"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraph("Before")}${paragraph(target, properties)}${paragraph("After")}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${styles}</w:styles>`)
  });
}

function pageBreak(bytes: Uint8Array) {
  let enabled = false;
  for (let at = 0; at < bytes.length;) {
    const code = bytes[at]! | bytes[at + 1]! << 8;
    const size = [1, 1, 2, 4, 2, 2, 0, 3][code >>> 13]!;
    assert.ok(size > 0 && at + 2 + size <= bytes.length);
    if (code === 0x2407) enabled = bytes[at + 2] === 1; // sprmPFPageBreakBefore.
    at += 2 + size;
  }
  return enabled;
}

// Read MS-DOC PlcBtePapx/PapxFkp directly, without the product's DOC importer.
function paragraphs(doc: Uint8Array) {
  const streams = readCfb(doc, {signal, limits: defaultSsconvertLimits});
  const word = streams.get("WordDocument")!, table = streams.get("1Table")!;
  const fib = new DataView(word.buffer, word.byteOffset), index = new DataView(table.buffer, table.byteOffset);
  const end = fib.getUint32(28, true), offset = fib.getUint32(258, true), count = (fib.getUint32(262, true) - 4) / 8;
  const result: {text: string; pageBreakBefore: boolean}[] = [];
  let previous = fib.getUint32(24, true);
  for (let page = 0; page < count; page++) {
    assert.equal(index.getUint32(offset + page * 4, true), previous);
    const position = index.getUint32(offset + (count + 1) * 4 + page * 4, true) * 512;
    const fkp = word.subarray(position, position + 512), view = new DataView(fkp.buffer, fkp.byteOffset), runs = fkp[511]!;
    for (let run = 0; run < runs; run++) {
      assert.equal(view.getUint32(run * 4, true), previous);
      const next = view.getUint32(run * 4 + 4, true), pointer = fkp[(runs + 1) * 4 + run * 13]! * 2;
      assert.ok(next > previous && next <= end);
      let pageBreakBefore = false;
      if (pointer) {
        assert.ok(pointer >= (runs + 1) * 4 + runs * 13);
        const header = fkp[pointer] ? 1 : 2;
        const length = header === 1 ? fkp[pointer]! * 2 - 1 : fkp[pointer + 1]! * 2;
        assert.ok(pointer + header + length <= 511);
        if (length >= 2) {
          assert.equal(view.getUint16(pointer + header, true), 0, "Normal paragraph style");
          pageBreakBefore = pageBreak(fkp.subarray(pointer + header + 2, pointer + header + length));
        }
      }
      const text = new TextDecoder("utf-16le").decode(word.subarray(previous, next));
      assert.ok(text.endsWith("\r"));
      for (const paragraph of text.slice(0, -1).split("\r")) result.push({text: paragraph, pageBreakBefore});
      previous = next;
    }
    assert.equal(index.getUint32(offset + (page + 1) * 4, true), previous);
  }
  assert.equal(previous, end);
  return result;
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM PAPX grpprls, excluding istd.
// DOC SHA-256: 3047ac47bb93b54417c9dd641598e0ec1ec4918ff6bb26a59c68db2134eafb07.
// FC ranges: Before 2048..2062, Target 2062..2444, After 2444..2456.
// Its independent PDF reread places Before on page 1, Target + After on page 2;
// the same-text plain control occupies one page. DOCX reread uses w:br type="page".
const reference = ["032400612400412400", "032400612400072401412400", "032400612400412400"];
const expected = ["Before", target, "After"].map((text, index) => ({text, pageBreakBefore: index === 1}));

it("exports page-break-before with the recorded Word97 paragraph flag and resets its neighbors", () => {
  assert.deepEqual(reference.map(bytes => pageBreak(Buffer.from(bytes, "hex"))), expected.map(p => p.pageBreakBefore));
  for (const enabled of [true, false]) {
    const files = new Map([["/input.docx", input(enabled ? "<w:pageBreakBefore/>" : "")]]);
    const result = runSofficeCliSync(["--convert-to", "doc", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(paragraphs(files.get("/input.doc")!), expected.map(p => ({...p, pageBreakBefore: enabled && p.pageBreakBefore})));
  }
});

it("preserves inherited page breaks and explicit false overrides", () => {
  const styles = '<w:style w:type="paragraph" w:styleId="Parent"><w:pPr><w:pageBreakBefore/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Parent"/></w:style>';
  for (const value of [undefined, "1", "true", "on", "0", "false", "off"]) {
    const files = new Map([["/input.docx", input('<w:pStyle w:val="Child"/>' + (value === undefined ? "" : `<w:pageBreakBefore w:val="${value}"/>`), styles)]]);
    const result = runSofficeCliSync(["--convert-to", "doc", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const enabled = value === undefined || ["1", "true", "on"].includes(value);
    assert.deepEqual(paragraphs(files.get("/input.doc")!), expected.map(p => ({...p, pageBreakBefore: enabled && p.pageBreakBefore})));
  }
});

it("keeps page-break boundaries through blank paragraphs, headings, UTF-16 and multiple FKPs", () => {
  const blocks: DocBlock[] = [], expected: {text: string; pageBreakBefore: boolean}[] = [];
  for (let i = 0; i < 160; i++) {
    if (i % 2 === 0) blocks.push({kind: "pageBreakBefore"});
    const text = i % 3 ? `😀${i}\r\n後\n` : "";
    blocks.push({kind: i % 5 ? "paragraph" : "heading", text});
    expected.push({text: text.replaceAll("\r\n", "\v").replaceAll("\n", "\v"), pageBreakBefore: i % 2 === 0});
  }
  assert.deepEqual(paragraphs(writeWord97(blocks, signal)), expected);
});

it("keeps page-break output identical across byte, sync, file and command routes", async () => {
  const source = input(), original = source.slice(), args = ["--headless", "--convert-to", "doc", "/input.docx"];
  const files = new Map([["/input.docx", source]]), result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/input.doc")!;
  assert.deepEqual(paragraphs(output), expected);
  assert.equal((await runSofficeCli(args, files)).exitCode, 0);
  assert.deepEqual(files.get("/input.doc"), output);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    assert.equal((await runSofficeFileCli(args, {filesystem: fs, ...sinks})).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), output);
    assert.equal((await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal, stdin: toByteSource(""), ...sinks})).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), output);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(source, original);
  } finally {await fs.destroy();}
});

for (const mode of ["budget", "cancel"] as const) it(`keeps page-break DOC export atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), source = input(), keep = encode("KEEP");
  try {
    await writeFuseFile(fs, "/input.docx", source); await writeFuseFile(fs, "/input.doc", keep);
    if (mode === "cancel") controller.abort();
    await assert.rejects(runSofficeFileCli(["--convert-to", "doc", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {assert.fail("No success output");}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), keep);
  } finally {await fs.destroy();}
});

it("rejects unattached page-break-before markers and unsupported break kinds", () => {
  assert.throws(() => writeWord97([{kind: "pageBreakBefore"}], signal), /requires a body paragraph/);
  assert.throws(() => writeWord97([{kind: "pageBreakBefore"}, {kind: "table", columnWidths: [72], rows: [["Cell"]]}], signal), /requires a body paragraph/);
  for (const kind of ["pageBreak", "columnBreak"] as const)
    assert.throws(() => writeWord97([{kind}, {kind: "paragraph", text: "Target"}], signal), /unsupported/);
});
