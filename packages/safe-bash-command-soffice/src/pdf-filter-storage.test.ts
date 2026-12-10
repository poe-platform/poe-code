import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeFileCli } from "./index.js";

// LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573,
// chart2/qa/extras/data/xlsx/column-style.xlsx (unchanged).
const large = readFileSync(new URL("./fixtures/column-style.xlsx", import.meta.url));
const small = readFileSync(new URL("./fixtures/numbers-small.xlsx", import.meta.url));
const sentinel = new TextEncoder().encode("QA destination sentinel");

async function convert(route: string, input: Uint8Array, filter?: string, signal = new AbortController().signal) {
  const files = new Map([["/input.xlsx", input], ["/out/input.pdf", sentinel]]);
  const filesystem = createMemoryFuseFileSystem();
  await mkdirFusePath(filesystem, "/out");
  for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
  let stderr = "";
  const io = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
  const args = ["--headless", "--convert-to", filter === undefined ? "pdf" : `pdf:calc_pdf_Export:${filter}`, "--outdir", "/out", "/input.xlsx"];
  const result = route === "map" ? await runSofficeCli(args, files, "/", { signal }) : route === "retained" ? await runSofficeFileCli(args, {
    filesystem:filesystem, signal, ...io
  }) : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs:filesystem,
    ...createCommandArguments(args), signal, stdin: toByteSource(""), ...io });
  assert.equal(Buffer.compare(route === "map" ? files.get("/input.xlsx")! : await readFuseFile(filesystem, "/input.xlsx"), input), 0);
  assert.deepEqual((await readFuseDirectory(filesystem, "/out")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
  return { ...result, stderr: "stderr" in result ? result.stderr : stderr,
    bytes: route === "map" ? files.get("/out/input.pdf")! : await readFuseFile(filesystem, "/out/input.pdf") };
}

for (const [size, input] of [["large", large], ["small", small]] as const) {
  it(`PDF filters work across all async routes for ${size} output`, async () => {
    const baseline = await convert("map", input);
    assert.equal(baseline.exitCode, 0, baseline.stderr);
    assert.equal(baseline.bytes.length > 16384, size === "large");
    const source = PdfDocument.load(baseline.bytes);
    for (const filter of ["{}", '{"PageRange":{"type":"string","value":"1"}}',
      ...(source.pageCount > 1 ? ['{"PageRange":{"type":"string","value":"2"}}'] : []), '{"PageRange":{"type":"string","value":"1-2"}}',
      '{"SelectPdfVersion":{"type":"long","value":17}}']) {
      let reference: Uint8Array | undefined;
      for (const route of ["map", "retained", "command"]) {
        const result = await convert(route, input, filter);
        assert.equal(result.exitCode, 0, `${route}: ${result.stderr}`);
        const pdf = PdfDocument.load(result.bytes);
        const page = JSON.parse(filter).PageRange?.value;
        const selected = page === "1" ? [0] : page === "2" && source.pageCount > 1 ? [1] : source.getPages().map((_, i) => i);
        assert.equal(pdf.pageCount, selected.length);
        const expected = PdfDocument.create();
        expected.copyPagesFrom(source, selected);
        assert.equal(pdf.extractText(), expected.extractText());
        if (filter.includes("SelectPdfVersion")) assert.equal(new TextDecoder().decode(result.bytes.subarray(0, 8)), "%PDF-1.7");
        if (reference) assert.deepEqual(result.bytes, reference);
        reference = result.bytes;
      }
    }
  });
}

for (const route of ["retained", "command"]) it(`${route} reports filter storage failure and preserves destination`, async t => {
  const read = PagedStorage.prototype.read;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    const bytes = await read.call(this, position, length);
    if (new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-") throw new Error("filter read failed");
    return bytes;
  });
  const result = await convert(route, large, "{}");
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /conversion failed: filter read failed/);
  assert.deepEqual(result.bytes, sentinel);
});

for (const route of ["retained", "command"]) it(`${route} preserves cancellation during PDF filtering`, async t => {
  const controller = new AbortController(), reason = new Error("cancel PDF filter");
  const read = PagedStorage.prototype.read;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    const bytes = await read.call(this, position, length);
    if (new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-") controller.abort(reason);
    return bytes;
  });
  await assert.rejects(convert(route, large, "{}", controller.signal), error => error === reason);
});

for (const route of ["retained", "command"]) it(`${route} reports filtered PDF write failure`, async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let filtering = false;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    const bytes = await read.call(this, position, length);
    if (new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-") filtering = true;
    return bytes;
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    if (filtering) throw new Error("filter write failed");
    await write.call(this, position, bytes);
  });
  const result = await convert(route, large, "{}");
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /conversion failed: filter write failed/);
  assert.deepEqual(result.bytes, sentinel);
});
