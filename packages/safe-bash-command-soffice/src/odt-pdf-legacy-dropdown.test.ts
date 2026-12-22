import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-pdf-legacy-dropdown/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-legacy-dropdown/${name}.odt`, import.meta.url)));
async function convert(input: Uint8Array, route: "command" | "file" | "bytes" = "command", format = "pdf") {
  const original = input.slice(), args = ["--headless", "--convert-to", format, "/input.odt"];
  if (route === "bytes") {
    const files = new Map([["/input.odt", input]]), result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), original);
    return files.get(`/input.${format}`)!;
  }
  const fs = createMemoryFuseFileSystem(), scratch = new Set<unknown>();
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}};
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: backing, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: backing,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.odt", `input.${format}`].sort());
    return await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}

for (const sample of reference.cases) it(`paints recorded ODT legacy dropdown selection: ${sample.name}`, async () => {
  const input = fixture(sample.name);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const pdf = PdfDocument.load(await convert(input));
  // Paired-field raw-space differences are outside the recorded label contract.
  if (sample.name === "paired") assert.equal(pdf.extractText().replaceAll(" ", ""), sample.text.replaceAll(" ", ""));
  else assert.equal(pdf.extractText(), sample.text);
  assert.ok(pdf.extractText().endsWith("\nUnchanged ordinary text."));
  assert.equal(pdf.getFormFields().length, sample.widgets);
});
for (const route of ["file", "bytes"] as const) it(`paints independent selected labels through the ${route} API`, async () => {
  const pdf = PdfDocument.load(await convert(fixture("paired"), route));
  assert.equal(pdf.extractText().replaceAll(" ", ""), reference.cases[2]!.text.replaceAll(" ", ""));
  assert.deepEqual(pdf.getFormFields(), []);
});

const field = (selected: number, choices: string[]) => `<field:fieldmark field:type="vnd.oasis.opendocument.field.FORMDROPDOWN"><field:param field:value="${selected}" field:name="Dropdown_Selected"/>${choices.map(value => `<field:param field:value="${value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;")}" field:name="Dropdown_ListEntry"/>`).join("")}</field:fieldmark>`;
const document = (body: string) => createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:field="urn:openoffice:names:experimental:ooo-ms-interop:xmlns:field:1.0"><office:body><office:text><text:p>${body}</text:p></office:text></office:body></office:document-content>`)});

it("keeps a second field independent when the first selection changes", async () => {
  const choices = ["A&B", "C<2", "Café"];
  const pdf = PdfDocument.load(await convert(document(`Before ${field(1, choices)}/${field(2, choices)} After`)));
  assert.equal(pdf.extractText(), "Before C<2/Café After");
});

it("streams choices and preserves empty and duplicate list positions", async t => {
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  const label = "Café & <2 ".repeat(10).trim();
  const input = document(`${field(3, ["", "unused".repeat(4000), label, label])}|${field(0, ["", "wrong"])}|End`);
  const text = PdfDocument.load(await convert(input)).extractText();
  assert.equal(text.split("\n").join(" "), `${label}||End`);
});

it("continues omitting point-field labels from plain TXT", async () => {
  const text = decode(await convert(fixture("paired"), "bytes", "txt"));
  assert.ok(text.includes("Before") && text.includes("After") && text.includes("Unchanged ordinary text."));
  assert.ok(!text.includes("A&B") && !text.includes("Café"));
});

for (const mode of ["cancel", "storage", "budget"] as const) it(`preserves the destination and closes dropdown storage on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const reason = new Error("dropdown storage failed"), input = fixture("paired"), sentinel = encode("existing output");
  let injected = false;
  const write = PagedStorage.prototype.write;
  if (mode !== "budget") t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes) === "A&B") {
      injected = true;
      if (mode === "cancel") controller.abort(reason);
      else throw reason;
    }
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", sentinel);
    let diagnostic = "";
    const execution = runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {filesystem, signal: controller.signal,
      limits: mode === "budget" ? {maxOutputBytes: 1} : {}, stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "cancel") await assert.rejects(execution, error => error === reason);
    else if (mode === "budget") await assert.rejects(execution, /limit/i);
    else {assert.equal((await execution).exitCode, 1); assert.ok(diagnostic.includes("storage"), diagnostic);}
    if (mode !== "budget") assert.equal(injected, true);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), sentinel);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
