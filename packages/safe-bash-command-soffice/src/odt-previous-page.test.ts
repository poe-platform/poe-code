import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {formatOdtPageField} from "./odt-page-field.js";
import reference from "./fixtures/odt-previous-page/reference.json" with {type: "json"};

const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/odt-previous-page/${name}.odt`, import.meta.url)));
async function convert(input: Uint8Array, format: "pdf" | "txt", route: "command" | "file" = "command") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", format === "txt" ? "txt:Text:UTF8" : "pdf", "/input.odt"];
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", `input.${format}`]);
    return await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}

for (const {name, values} of reference.body) it(`matches recorded WASM previous-page body and controls: ${name}`, async () => {
  const input = await fixture(name), expected = values.map((value, page) => `P${page + 1} [${value}] literal 99`);
  assert.equal(new TextDecoder().decode(await convert(input, "txt")), expected.join("\n") + "\n");
  const pdf = PdfDocument.load(await convert(input, "pdf"));
  assert.equal(pdf.pageCount, values.length);
  for (let page = 0; page < pdf.pageCount; page++) {
    assert.equal(pdf.getPage(page).extractText().trim(), expected[page]);
    assert.deepEqual([pdf.getPage(page).width, pdf.getPage(page).height], [612, 792]);
  }
});

for (const {name, values} of reference.stories) it(`matches recorded WASM previous-page header/footer and controls: ${name}`, async () => {
  const pdf = PdfDocument.load(await convert(await fixture(name), "pdf"));
  assert.equal(pdf.pageCount, values.length);
  for (let page = 0; page < pdf.pageCount; page++) {
    const text = pdf.getPage(page).extractText();
    for (const label of ["HDR", "FTR"]) assert.ok(text.includes(`${label} [${values[page]}] literal 99`), text);
    assert.ok(text.includes(`BODY ${page + 1}`), text);
  }
});

it("evaluates previous-page fields through file, asynchronous and synchronous byte routes", async () => {
  const input = await fixture("previous-i"), expected = "P1 [] literal 99\nP2 [i] literal 99\nP3 [ii] literal 99\n";
  assert.equal(new TextDecoder().decode(await convert(input, "txt", "file")), expected);
  for (const sync of [false, true]) {
    const files = new Map([["/input.odt", input]]), args = ["--convert-to", "txt:Text:UTF8", "/input.odt"];
    const result = sync ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    if (sync) {
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes("asynchronous runSofficeCli API"), result.stderr);
      assert.equal(files.has("/input.txt"), false);
    } else {
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(new TextDecoder().decode(files.get("/input.txt")), expected);
    }
    assert.deepEqual(files.get("/input.odt"), input);
  }
});

for (const format of ["txt", "pdf"]) for (const mode of ["limit", "cancel"]) it(`keeps previous-page ${format} output atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = await fixture("previous-i"), previous = new TextEncoder().encode("previous output"), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, `/input.${format}`, previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", format, "/input.odt"], {
      filesystem: fs,
      inputBudget: {check() {if (mode === "cancel") setTimeout(() => controller.abort(), 0);}},
      signal: controller.signal, limits: mode === "limit" ? {maxOutputBytes: 1} : {},
      stdout: {async write() {assert.fail("No success output");}}, stderr: {async write() {}}
    }), mode === "limit" ? RangeError : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, `/input.${format}`), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", `input.${format}`]);
  } finally {await fs.destroy();}
});

// Writer ExpandImpl checks the previous selector before the adjusted value.
it("preserves previous selection boundaries when adjustment cancels or extends the offset", () => {
  assert.equal(formatOdtPageField(1, 3, "decimal", {adjustment: 0, selection: -1}), "1");
  assert.equal(formatOdtPageField(1, 3, "lowerRoman", {adjustment: 0, selection: -1}), "");
  assert.equal(formatOdtPageField(2, 3, "lowerRoman", {adjustment: 0, selection: -1}), "ii");
  assert.equal(formatOdtPageField(1, 3, "decimal", {adjustment: -2, selection: -1}), "");
  assert.equal(formatOdtPageField(2, 3, "decimal", {adjustment: -2, selection: -1}), "0");
  assert.equal(formatOdtPageField(3, 3, "decimal", {adjustment: 1, selection: -1}), "");
});

it("evaluates empty, nested and table previous-page fields after pagination", async () => {
  const encode = (value: string) => new TextEncoder().encode(value);
  const input = createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><office:automatic-styles><style:style style:name="Break" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style></office:automatic-styles><office:body><office:text><text:p>Empty:<text:page-number text:select-page="previous"/> Roman:<text:page-number text:select-page="previous" style:num-format="i"><text:span>99</text:span></text:page-number> literal 99</text:p><text:p text:style-name="Break">Second</text:p><table:table><table:table-row><table:table-cell><text:p>Table:<text:page-number text:select-page="previous">99</text:page-number></text:p></table:table-cell></table:table-row></table:table></office:text></office:body></office:document-content>`)});
  const pdf = PdfDocument.load(await convert(input, "pdf"));
  assert.equal(pdf.pageCount, 2);
  assert.equal(pdf.getPage(0).extractText().trim(), "Empty:0 Roman: literal 99");
  assert.ok(pdf.getPage(1).extractText().includes("Table:1"));
  assert.equal(new TextDecoder().decode(await convert(input, "txt")), "Empty:0 Roman: literal 99\nSecond\nTable:1\n\n");
});

it("rejects synchronous previous-page PDF stories without replacing existing output", async () => {
  const input = await fixture("story-previous"), previous = new TextEncoder().encode("previous output"), files = new Map([["/input.odt", input], ["/input.pdf", previous]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("asynchronous runSofficeCli API"), result.stderr);
  assert.deepEqual(files.get("/input.odt"), input);
  assert.deepEqual(files.get("/input.pdf"), previous);
});

for (const fail of [false, true]) it(`bounds previous-page storage and releases scratch files (${fail ? "failure" : "success"})`, async () => {
  const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(await fixture("previous-i"))), "padding.bin": new Uint8Array(9 * 1024 * 1024)});
  const fs = createMemoryFuseFileSystem(), previous = new TextEncoder().encode("previous output"), stopped = new Error("storage full"), scratch = new Set<unknown>();
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), read = fs.read.bind(fs), write = fs.write!.bind(fs);
  let created = 0, writes = 0;
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.txt", previous);
    fs.createAnonymous = async (...args) => {const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry;};
    fs.release = async (...args) => {scratch.delete(args[1]); return release(...args);};
    fs.read = async (...args) => {assert.ok(args[3] <= 16384); return read(...args);};
    fs.write = async (...args) => {
      if (scratch.has(args[1])) {
        assert.ok(args[3].length <= 16384);
        if (++writes === 8 && fail) throw stopped;
      }
      return write(...args);
    };
    const operation = runSofficeFileCli(["--convert-to", "txt:Text:UTF8", "/input.odt"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    if (fail) await assert.rejects(operation, error => error === stopped);
    else assert.equal((await operation).exitCode, 0);
    assert.ok(created > 0 && writes > 0);
    assert.equal(scratch.size, 0);
    fs.read = read;
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    if (fail) assert.deepEqual(await readFuseFile(fs, "/input.txt"), previous);
    else assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.txt")), "P1 [] literal 99\nP2 [i] literal 99\nP3 [ii] literal 99\n");
  } finally {await fs.destroy();}
});

for (const [format, values] of [["i", ["", "i", "ii"]], ["A", ["", "A", "B"]]] as const) it(`formats previous-page ${format} in both stories`, async () => {
  const entries = Object.fromEntries(readZipArchiveEntries(await fixture("story-previous")));
  entries["styles.xml"] = new TextEncoder().encode(new TextDecoder().decode(entries["styles.xml"]).replaceAll('text:select-page="previous"', `text:select-page="previous" style:num-format="${format}"`));
  const pdf = PdfDocument.load(await convert(createStoredZipArchive(entries), "pdf"));
  assert.equal(pdf.pageCount, 3);
  for (let page = 0; page < 3; page++) for (const label of ["HDR", "FTR"])
    assert.ok(pdf.getPage(page).extractText().includes(`${label} [${values[page]}] literal 99`));
});
