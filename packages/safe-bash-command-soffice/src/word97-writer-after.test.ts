import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
import {defaultSsconvertLimits} from "@poe-code/spreadsheet-engine";
import {readCfb} from "@poe-code/spreadsheet-format-xls/biff-binary";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {writeWord97} from "./word97-writer.js";

const signal = new AbortController().signal, encode = new TextEncoder();
const args = ["--headless", "--convert-to", "doc", "/input.docx"];
const target = "Target paragraph with ordinary words. ".repeat(5);
function document(after: string, styles = "") {
  return createStoredZipArchive({
    "word/document.xml": encode.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${["Before", target, "After"].map((text, i) => `<w:p><w:pPr>${i === 1 ? after : ""}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="24"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`).join("")}</w:body></w:document>`),
    "word/styles.xml": encode.encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${styles}</w:styles>`)
  });
}

// PAPX grpprls from @matbee/libreoffice-converter 2.7.2 WASM, excluding istd.
// Its independent DOC -> DOCX readback has before=0/after=400 only on Target;
// PDF readback keeps Target's line pitch and moves After down exactly 20pt.
const reference = ["032400612400412400", "03240061240013a4000014a49001412400", "032400612400412400"];
function spacing(bytes: Uint8Array) {
  let before = 0, after = 0, line = 240, multiple = 1;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 0; at < bytes.length;) {
    const code = view.getUint16(at, true), size = [1, 1, 2, 4, 2, 2, 0, 3][code >>> 13]!;
    assert.ok(size > 0 && at + 2 + size <= bytes.length);
    if (code === 0xa413) before = view.getUint16(at + 2, true);
    if (code === 0xa414) after = view.getUint16(at + 2, true);
    if (code === 0x6412) {line = view.getInt16(at + 2, true); multiple = view.getInt16(at + 4, true);}
    at += size + 2;
  }
  return {before, after, line, multiple};
}

// Inspect MS-DOC PlcBtePapx/FKP records directly, without the package's DOC reader.
function paragraphs(bytes: Uint8Array) {
  const streams = readCfb(bytes, {signal, limits: defaultSsconvertLimits});
  const word = streams.get("WordDocument")!, table = streams.get("1Table")!;
  const fib = new DataView(word.buffer, word.byteOffset, word.byteLength), bte = new DataView(table.buffer, table.byteOffset, table.byteLength);
  const position = fib.getUint32(258, true), count = (fib.getUint32(262, true) - 4) / 8;
  const result: {text: string; before: number; after: number; line: number; multiple: number}[] = [];
  let next = fib.getUint32(24, true);
  for (let page = 0; page < count; page++) {
    assert.equal(bte.getUint32(position + page * 4, true), next);
    const offset = bte.getUint32(position + (count + 1) * 4 + page * 4, true) * 512;
    const fkp = new DataView(word.buffer, word.byteOffset + offset, 512), length = fkp.getUint8(511);
    assert.ok(length > 0);
    for (let run = 0; run < length; run++) {
      assert.equal(fkp.getUint32(run * 4, true), next);
      const end = fkp.getUint32((run + 1) * 4, true), pointer = fkp.getUint8((length + 1) * 4 + run * 13) * 2;
      assert.ok(end > next && pointer >= (length + 1) * 4 + length * 13);
      const odd = fkp.getUint8(pointer), size = odd ? odd * 2 - 1 : fkp.getUint8(pointer + 1) * 2;
      const start = pointer + (odd ? 1 : 2);
      // The existing all-default document uses a compact singleton PAPX.
      assert.ok((size >= 2 || count === 1 && length === 1 && odd === 1) && start + size <= 511);
      assert.equal(fkp.getUint16(start, true), 0, "Normal paragraph style");
      const text = new TextDecoder("utf-16le").decode(word.subarray(next, end));
      assert.ok(text.endsWith("\r"));
      const properties = spacing(word.subarray(offset + start + 2, offset + start + size));
      for (const paragraph of text.slice(0, -1).split("\r")) result.push({text: paragraph + "\r", ...properties});
      next = end;
    }
    assert.equal(bte.getUint32(position + (page + 1) * 4, true), next);
  }
  assert.equal(next, fib.getUint32(28, true));
  return result;
}

test("DOCX after-spacing matches recorded Word97 paragraph records without changing text or line pitch", () => {
  for (const after of ["", '<w:spacing w:after="400"/>']) {
    const input = document(after), original = input.slice(), files = new Map([["/input.docx", input]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(paragraphs(files.get("/input.doc")!), ["Before\r", target + "\r", "After\r"].map((text, i) => ({
      text, ...spacing(Buffer.from(reference[after ? i : 0]!, "hex"))
    })));
  }
});

test("DOCX paragraph after-spacing inherits styles and preserves explicit zero", () => {
  const styles = '<w:style w:type="paragraph" w:styleId="Parent"><w:pPr><w:spacing w:after="400"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Parent"/></w:style>';
  for (const reset of [false, true]) {
    const files = new Map([["/input.docx", document(`<w:pStyle w:val="Child"/>${reset ? '<w:spacing w:after="0"/>' : ""}`, styles)]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(paragraphs(files.get("/input.doc")!).map(p => p.after), [0, reset ? 0 : 400, 0]);
  }
});

test("Word97 after-spacing spans multiple FKPs with empty paragraphs and normalized UTF-16 boundaries", () => {
  const blocks = Array.from({length: 101}, (_, i) => ({kind: "paragraph" as const, text: i % 3 ? "A\r\n😀B\nC" : "", spaceAfter: i / 20}));
  assert.deepEqual(paragraphs(writeWord97(blocks, signal)), blocks.map((block, i) => ({
    text: (block.text ? "A\v😀B\vC" : "") + "\r", before: 0, after: i, line: 240, multiple: 1
  })));
  assert.deepEqual(paragraphs(writeWord97([], signal)), [{text: "\r", before: 0, after: 0, line: 240, multiple: 1}]);
  assert.equal(paragraphs(writeWord97([{kind: "paragraph", text: "Limit", spaceAfter: 65535 / 20}], signal))[0]!.after, 65535);
  for (const spaceAfter of [-1, 65536 / 20, NaN, Infinity])
    assert.throws(() => writeWord97([{kind: "paragraph", text: "Limit", spaceAfter}], signal), /paragraph after-spacing/);
});

test("Word97 after-spacing is identical across sync, async, file and command APIs", async () => {
  const input = document('<w:spacing w:after="400"/>'), original = input.slice(), files = new Map([["/input.docx", input]]);
  assert.equal(runSofficeCliSync(args, files).exitCode, 0);
  const expected = files.get("/input.doc")!;
  for (const route of ["async", "file", "command"]) {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const files = new Map([["/input.docx", input]]);
      let stderr = "";
      const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
      const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal, stdin: toByteSource(""), ...createCommandArguments(args), ...io});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      assert.deepEqual(route === "async" ? files.get("/input.doc") : await readFuseFile(fs, "/input.doc"), expected);
      assert.deepEqual(input, original);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    } finally {await fs.destroy();}
  }
});

for (const mode of ["range", "budget", "cancel"] as const) test(`Word97 after-spacing preserves source and destination on ${mode} failure`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(`<w:spacing w:after="${mode === "range" ? 65536 : 400}"/>`), keep = encode.encode("KEEP");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.doc", keep);
    const run = () => runSofficeFileCli(args, {
      filesystem: mode === "cancel" ? {...fs, async publish(...args) {controller.abort(); return fs.publish!(...args);}} : fs,
      signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {assert.fail("No success output");}}, stderr: {async write() {}}
    });
    if (mode === "range") assert.equal((await run()).exitCode, 1);
    else await assert.rejects(run);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), keep);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.doc", "input.docx"]);
  } finally {await fs.destroy();}
});
