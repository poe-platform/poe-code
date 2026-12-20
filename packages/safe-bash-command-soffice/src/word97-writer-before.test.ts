import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {defaultSsconvertLimits} from "@poe-code/spreadsheet-engine";
import {readCfb} from "@poe-code/spreadsheet-format-xls/biff-binary";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {writeWord97} from "./word97-writer.js";

const signal = new AbortController().signal;
const encode = (text: string) => new TextEncoder().encode(text);
const target = Array(5).fill("Target paragraph with ordinary words.").join(" ");
function input(before = 400, styles = "", properties = `<w:spacing w:before="${before}"/>`) {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Before</w:t></w:r></w:p><w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${target}</w:t></w:r></w:p><w:p><w:pPr><w:spacing w:before="0"/></w:pPr><w:r><w:t>After</w:t></w:r></w:p></w:body></w:document>`),
    ...(styles ? {"word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${styles}</w:styles>`)} : {})
  });
}

function beforeSpacing(bytes: Uint8Array) {
  let before = 0;
  for (let at = 0; at < bytes.length;) {
    const code = bytes[at]! | bytes[at + 1]! << 8;
    const size = [1, 1, 2, 4, 2, 2, 0, 3][code >>> 13]!;
    assert.ok(size > 0 && at + 2 + size <= bytes.length);
    if (code === 0xa413) before = bytes[at + 2]! | bytes[at + 3]! << 8;
    at += 2 + size;
  }
  return before;
}

// Inspect MS-DOC PlcBtePapx/PapxFkp, independently of the Soffice DOC importer.
function paragraphs(doc: Uint8Array) {
  const streams = readCfb(doc, {signal, limits: defaultSsconvertLimits});
  const word = streams.get("WordDocument")!, table = streams.get("1Table")!;
  const fib = new DataView(word.buffer, word.byteOffset), index = new DataView(table.buffer, table.byteOffset);
  const end = fib.getUint32(28, true), offset = fib.getUint32(258, true), count = (fib.getUint32(262, true) - 4) / 8;
  const result: {text: string; before: number}[] = [];
  let previous = fib.getUint32(24, true);
  for (let page = 0; page < count; page++) {
    assert.equal(index.getUint32(offset + page * 4, true), previous);
    const position = index.getUint32(offset + (count + 1) * 4 + page * 4, true) * 512;
    const fkp = word.subarray(position, position + 512), view = new DataView(fkp.buffer, fkp.byteOffset), runs = fkp[511]!;
    for (let run = 0; run < runs; run++) {
      assert.equal(view.getUint32(run * 4, true), previous);
      const next = view.getUint32(run * 4 + 4, true), pointer = fkp[(runs + 1) * 4 + run * 13]! * 2;
      assert.ok(next > previous && next <= end);
      let before = 0;
      if (pointer) {
        assert.ok(pointer >= (runs + 1) * 4 + runs * 13);
        const header = fkp[pointer] ? 1 : 2;
        const length = header === 1 ? fkp[pointer]! * 2 - 1 : fkp[pointer + 1]! * 2;
        assert.ok(pointer + header + length <= 511);
        // The original default-only writer uses an empty Normal PAPX.
        if (length >= 2) {
          assert.equal(view.getUint16(pointer + header, true), 0);
          before = beforeSpacing(fkp.subarray(pointer + header + 2, pointer + header + length));
        }
      }
      const text = new TextDecoder("utf-16le").decode(word.subarray(previous, next));
      assert.ok(text.endsWith("\r"));
      for (const paragraph of text.slice(0, -1).split("\r")) result.push({text: paragraph, before});
      previous = next;
    }
    assert.equal(index.getUint32(offset + (page + 1) * 4, true), previous);
  }
  assert.equal(previous, end);
  return result;
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM PAPX grpprls.
// Before: FC 2048..2062; Target: 2062..2444; After: 2444..2456.
// The independent DOCX reread retains w:before="400" only on Target.
const reference = ["032400612400412400", "03240061240013a4900114a40000412400", "032400612400412400"];
const expected = [{text: "Before", before: 0}, {text: target, before: 400}, {text: "After", before: 0}];
it("preserves recorded Word97 before-spacing only on the target paragraph", () => {
  assert.deepEqual(reference.map(bytes => beforeSpacing(Buffer.from(bytes, "hex"))), expected.map(p => p.before));
  assert.deepEqual(paragraphs(writeWord97(expected.map(p => ({kind: "paragraph", text: p.text, spaceBefore: p.before / 20})), signal)), expected);
  const plain = new Map([["/input.docx", input(0)]]);
  assert.equal(runSofficeCliSync(["--convert-to", "doc", "/input.docx"], plain).exitCode, 0);
  assert.deepEqual(paragraphs(plain.get("/input.doc")!), expected.map(p => ({...p, before: 0})));
});

it("preserves inherited spacing and explicit zero overrides during DOCX decoding", () => {
  const styles = '<w:style w:type="paragraph" w:styleId="Parent"><w:pPr><w:spacing w:before="400"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Parent"/></w:style>';
  for (const reset of [false, true]) {
    const files = new Map([["/input.docx", input(400, styles, `<w:pStyle w:val="Child"/>${reset ? '<w:spacing w:before="0"/>' : ""}`)]]);
    const result = runSofficeCliSync(["--convert-to", "doc", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(paragraphs(files.get("/input.doc")!), expected.map(p => ({...p, before: reset ? 0 : p.before})));
  }
});

it("packs paragraph pages with independent spacing, empty paragraphs and UTF-16 breaks", () => {
  const blocks = Array.from({length: 160}, (_, i) => ({kind: "paragraph" as const, text: i % 3 ? `😀${i}\r\n後\n` : "", spaceBefore: i % 5 ? i / 20 : 0}));
  assert.deepEqual(paragraphs(writeWord97(blocks, signal)), blocks.map(p => ({text: p.text.replaceAll("\r\n", "\v").replaceAll("\n", "\v"), before: p.spaceBefore * 20})));
  assert.deepEqual(paragraphs(writeWord97([], signal)), [{text: "", before: 0}]);
  assert.deepEqual(paragraphs(writeWord97([{kind: "paragraph", text: "Maximum", spaceBefore: 65535 / 20}], signal)), [{text: "Maximum", before: 65535}]);
});

it("keeps before-spacing output identical across byte, sync, file and command routes", async () => {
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

it("rejects spacing outside Word97's unsigned twip range", () => {
  for (const spaceBefore of [-1, NaN, Infinity, 65536 / 20])
    assert.throws(() => writeWord97([{kind: "paragraph", text: "Target", spaceBefore}], signal), /Word97.*spacing|spacing.*Word97/);
  const keep = encode("KEEP"), files = new Map([["/input.docx", input(65536)], ["/input.doc", keep]]);
  assert.equal(runSofficeCliSync(["--convert-to", "doc", "/input.docx"], files).exitCode, 1);
  assert.deepEqual(files.get("/input.doc"), keep);
});

for (const mode of ["budget", "cancel"] as const) it(`keeps spaced DOC export atomic on ${mode}`, async () => {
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
