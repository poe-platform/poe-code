import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const reference = JSON.parse(await readFile(new URL("./fixtures/odt-total-page-format/reference.json", import.meta.url), "utf8")) as {
  pageSize: number[];
  cases: {file: string; values: string[]; sha256: string; instruction?: string}[];
};
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
async function convert(input: Uint8Array, spec: string, route: "command" | "file" | "async" = "command") {
  const fs = createMemoryFuseFileSystem(), original = input.slice(), files = new Map([["/input.odt", input]]);
  const args = ["--headless", "--convert-to", spec, "--outdir", "/", "/input.odt"];
  const output = `/input.${spec.split(":")[0]}`;
  let diagnostic = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    const memory = route === "async";
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), memory ? ["input.odt"] : ["input.odt", output.slice(1)].sort());
    return memory ? files.get(output)! : await readFuseFile(fs, output);
  } finally {await fs.destroy();}
}
function checkPdf(output: Uint8Array, values: string[], footer: boolean) {
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 3);
  for (let page = 0; page < 3; page++) {
    const current = pdf.getPage(page), text = current.extractText();
    assert.deepEqual([current.width, current.height], reference.pageSize);
    assert.ok(text.includes(`${footer ? "FTR" : `P${page + 1}`} [${values[page]}] literal 99`), text);
    if (footer) assert.ok(text.includes(`BODY ${page + 1}`), text);
  }
}
for (const entry of reference.cases) {
  const footer = entry.file.startsWith("footer-");
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-total-page-format/${entry.file}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), entry.sha256);
  it(`matches recorded WASM PDF values: ${entry.file}`, async () => {
    checkPdf(await convert(input, "pdf"), entry.values, footer);
  });
  if (!footer) it(`matches recorded WASM standard TXT values: ${entry.file}`, async () => {
    const expected = "\uFEFF" + entry.values.map((value, page) => `P${page + 1} [${value}] literal 99\n`).join("");
    assert.deepEqual(await convert(input, "txt:Text:UTF8"), new TextEncoder().encode(expected));
  });
  if (footer) {
    it(`retains the live footer numeral instruction in RTF: ${entry.file}`, async () => {
      const rtf = decode(await convert(input, "rtf"));
      assert.ok(rtf.includes(`{\\*\\fldinst ${entry.instruction!.replaceAll("\\", "\\\\")}}`), rtf);
    });
    it(`retains the live footer numeral instruction in DOCX: ${entry.file}`, async () => {
      const archive = readZipArchiveEntries(await convert(input, "docx"));
      const instructions = [...archive].filter(([name]) => name.startsWith("word/footer") && name.endsWith(".xml"))
        .flatMap(([, bytes]) => [...elements(parseXml(decode(bytes)))])
        .filter(node => node.localName === "fldSimple")
        .map(node => node.attributes.find(attribute => attribute.localName === "instr")?.value.trim());
      assert.ok(instructions.length > 0);
      assert.ok(instructions.every(instruction => instruction === entry.instruction), JSON.stringify(instructions));
    });
  }
}
for (const route of ["file", "async"] as const) it(`preserves formatted total pages through the ${route} API`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-total-page-format/body-count-I.odt", import.meta.url)));
  checkPdf(await convert(input, "pdf", route), ["III", "III", "III"], false);
});
for (const failure of ["limit", "cancel"] as const) it(`preserves existing output and source on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-total-page-format/footer-count-upper-roman.odt", import.meta.url)));
  const previous = new TextEncoder().encode("previous output");
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.rtf", previous);
    const wrapped = {...fs, async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {
      if (failure === "cancel") controller.abort();
      return fs.publish!(...args);
    }};
    const command = createSofficeCommand(failure === "limit" ? {limits: {maxOutputBytes: 100}} : {});
    const operation = command.execute({command: "soffice", cwd: "/", env: {}, fs: wrapped,
      ...createCommandArguments(["--headless", "--convert-to", "rtf", "/input.odt"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "cancel") await assert.rejects(async () => operation);
    else await assert.rejects(async () => operation, RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await fs.destroy();}
});

for (const source of ["body-count-I", "footer-count-lower-alpha"]) for (const format of ["pdf", "txt:Text:UTF8", "docx"]) it(`requires the async API for formatted ODT totals: ${source}, ${format}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-total-page-format/${source}.odt`, import.meta.url)));
  const output = `/input.${format.split(":")[0]}`, previous = new TextEncoder().encode("previous output");
  const files = new Map([["/input.odt", input], [output, previous]]);
  const result = runSofficeCliSync(["--convert-to", format, "/input.odt"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("asynchronous runSofficeCli"), result.stderr);
  assert.deepEqual(files.get(output), previous);
  assert.deepEqual(files.get("/input.odt"), input);
});

it("honors an explicit total-page format without a page-style definition", async () => {
  const original = new Uint8Array(await readFile(new URL("./fixtures/odt-total-page-format/body-count-I.odt", import.meta.url)));
  const entries = readZipArchiveEntries(original);
  entries.delete("styles.xml");
  const input = createStoredZipArchive(Object.fromEntries(entries));
  checkPdf(await convert(input, "pdf"), ["III", "III", "III"], false);
});
