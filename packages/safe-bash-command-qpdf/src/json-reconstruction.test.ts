import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { FuseFileSystem, FuseInode } from "@poe-code/safe-fs/contracts";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget, dictGet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCliSync } from "./index.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/json-reconstruction/${name}`, import.meta.url));
const input = fixture("shared-raster-account.pdf");
const original = PdfDocument.load(input);
const compressed = JSON.parse(fixture("compressed-image-update.json").toString());
const expectedFiles = new Map([["input.pdf", input], ["update.json", fixture("compressed-image-update.json")]]);
const expectedResult = runQpdfCliSync(["--update-from-json=update.json", "input.pdf", "expected.pdf"], expectedFiles);
assert.equal(expectedResult.exitCode, 0, expectedResult.stderr);
const redacted = PdfDocument.load(expectedFiles.get("expected.pdf")!);
const originalPixels = [0, 1].map(page => original.renderPageToPng(page));
const redactedPixels = [0, 1].map(page => redacted.renderPageToPng(page));
assert.deepEqual(redactedPixels[1], originalPixels[1], "public header pixels stay unchanged");
assert.notDeepEqual(redactedPixels[0], originalPixels[0], "redaction changes the full record");
const imageBytes = inflateSync(Buffer.from(compressed.qpdf[1]["obj:5 0 R"].stream.data, "base64"));

for (const mode of ["metadata", "compressed", "inline"]) it(`bounds private JSON reconstruction checks and preserves ${mode} output`, async t => {
  const update = structuredClone(compressed);
  if (mode === "inline") {
    const stream = update.qpdf[1]["obj:5 0 R"].stream;
    delete stream.dict["/Filter"];
    stream.data = imageBytes.toString("base64");
  }
  const json = mode === "metadata" ? fixture("small-metadata-update.json") : Buffer.from(JSON.stringify(update));
  if (mode === "metadata") assert.equal(json.length, 234);
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input.pdf", input); await writeFuseFile(fs, "/update.json", json);
  let target: FuseInode | undefined, metadata = 0, reads = 0, handles = 0;
  const budget = new PdfMemoryBudget((mode === "metadata" ? 2 : 8) * 1024 * 1024);
  const external = new Map<FuseInode, number>();
  const guarded = new Proxy(fs, { get(owner, key) {
    if (key === "write") return async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => {
      if (target === undefined && new TextDecoder().decode(args[3].subarray(0, 5)) === "%PDF-") target = args[0];
      assert.ok(args[3].length <= 65536);
      return fs.write!(...args);
    };
    if (key === "getattr") return async (...args: Parameters<FuseFileSystem["getattr"]>) => {
      if (args[0] === target) metadata++;
      if (external.has(args[0])) external.set(args[0], external.get(args[0])! + 1);
      return fs.getattr(...args);
    };
    if (key === "read") return async (...args: Parameters<FuseFileSystem["read"]>) => {
      if (args[0] === target) reads++;
      assert.ok(args[3] <= 65536);
      return fs.read(...args);
    };
    if (key === "open") return async (...args: Parameters<FuseFileSystem["open"]>) => {
      const result = await fs.open(...args); handles++;
      const { nlink } = await fs.getattr(args[0], result);
      if (nlink !== undefined && nlink > 0n) external.set(args[0], 0);
      return result;
    };
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => { const result = await fs.createAnonymous!(...args); handles++; return result; };
    if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => { await fs.release(...args); handles--; };
    const value = Reflect.get(owner, key); return typeof value === "function" ? value.bind(owner) : value;
  } });
  const carrier = createCommandArguments(["--update-from-json=/update.json", "/input.pdf", "/output.pdf"]), errors: Uint8Array[] = [];
  const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, memoryBudget: budget,
    signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes.slice()); } } });
  assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
  assert.equal(handles, 0); assert.equal(budget.liveBytes, 0);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input.pdf")), input);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/update.json")), json);
  assert.equal(external.size, 2);
  for (const checks of external.values()) assert.ok(checks >= 2, "external input identity remains checked");
  const output = await readFuseFile(fs, "/output.pdf"), document = PdfDocument.load(output);
  assert.deepEqual(document.getMetadata(), original.getMetadata());
  assert.equal(document.pageCount, 2);
  for (let page = 0; page < 2; page++) {
    assert.deepEqual(document.renderPageToPng(page), (mode === "metadata" ? originalPixels : redactedPixels)[page]);
    assert.deepEqual(document.getPage(page).getMediaBox(), original.getPage(page).getMediaBox());
    assert.deepEqual(document.getPage(page).getRawContentStream(), original.getPage(page).getRawContentStream());
  }
  const inspect = runQpdfCliSync(["/output.pdf", "--json-key=outlines", "--json"], new Map([["/output.pdf", output]]));
  assert.equal(inspect.exitCode, 0, inspect.stderr);
  assert.deepEqual(JSON.parse(inspect.stdout).outlines, compressed.outlines);
  const images = [...document.cos.objects.values()].flatMap(({ value }) => {
    if (value.kind !== "stream") return [];
    const subtype = dictGet(value.dict, "Subtype");
    return subtype?.kind === "name" && subtype.decoded === "Image" ? [value] : [];
  });
  assert.equal(images.length, 1, "old shared image must not survive as an unreferenced object");
  if (mode !== "metadata") {
    assert.deepEqual(Buffer.from(document.cos.decodeStream(images[0]!)), imageBytes);
  }
  t.diagnostic(JSON.stringify({ mode, metadata, reads }));
  assert.ok(target !== undefined);
  assert.ok(metadata <= 4 * reads + 8, `${metadata} metadata calls for ${reads} private reads`);
});
