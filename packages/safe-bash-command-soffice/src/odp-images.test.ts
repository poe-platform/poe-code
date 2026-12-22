import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, encodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const previous = encode("previous PDF");
async function fixture(name = "image") {
  return new Uint8Array(await readFile(new URL(`./fixtures/odp-images/${name}.odp`, import.meta.url)));
}
async function variant(change: (content: string) => string, media: Record<string, Uint8Array> = {}) {
  const entries = readZipArchiveEntries(await fixture());
  entries.set("content.xml", encode(change(new TextDecoder().decode(entries.get("content.xml")))));
  return createStoredZipArchive({...Object.fromEntries(entries), ...media});
}
async function convert(input: Uint8Array, route: "command" | "file" | "sync" | "async", failure?: string) {
  const original = input.slice();
  const args = ["--headless", "--convert-to", "pdf", "/input.odp"];
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.odp", input], ["/input.pdf", previous]]);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, failure ? 1 : 0, result.stderr);
    assert.deepEqual(files.get("/input.odp"), original);
    assert.deepEqual([...files.keys()].sort(), ["/input.odp", "/input.pdf"]);
    if (failure) {
      assert.ok(result.stderr.includes(failure), result.stderr);
      assert.deepEqual(files.get("/input.pdf"), previous);
      return;
    }
    return PdfDocument.load(files.get("/input.pdf")!);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, failure ? 1 : 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
    const output = await readFuseFile(fs, "/input.pdf");
    if (failure) {
      assert.ok(diagnostic.includes(failure), diagnostic);
      assert.deepEqual(output, previous);
      return;
    }
    return PdfDocument.load(output);
  } finally { await fs.destroy(); }
}

for (const route of ["sync", "async", "command", "file"] as const) {
  for (const name of ["control", "image"]) it(`retains the recorded ODP ${name} pixels and frame (${route})`, async () => {
    const pdf = (await convert(await fixture(name), route))!;
    assert.deepEqual(pdf.extractPages().map(page => [page.width, page.height]), [[720, 540]]);
    assert.equal(pdf.extractText().trim(), "SLIDE 1 marker");
    const images = pdf.getPage(0).evaluateDisplayList().images;
    assert.equal(images.length, name === "control" ? 0 : 1);
    if (name === "image") {
      const image = images[0]!;
      assert.deepEqual([image.width, image.height], [80, 40]);
      assert.deepEqual(image.matrix, [144, 0, 0, 72, 72, 396]);
      assert.ok(image.decodedRgba);
      assert.ok(image.decodedRgba.filter((_, index) => index % 4 === 3).every(alpha => alpha === 255));
      // RGB digest recorded from the actual LibreOffice WASM PDF's decoded image.
      assert.equal(createHash("sha256").update(image.decodedRgba.filter((_, index) => index % 4 !== 3)).digest("hex"), "0c1137f9b39d2e51597206946cd094e83843c54df16d058828a6e3112ced5df5");
    }
  });

  it(`keeps image-only slides, small frames and distinct slide images (${route})`, async () => {
    const pdf = (await convert(await variant(xml => xml.replace("</office:presentation>", '<draw:page draw:master-page-name="Default"><draw:frame svg:x="3in" svg:y="2in" svg:width="2pt" svg:height="1pt"><draw:image xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="./Pictures/second%20image.png"/></draw:frame></draw:page></office:presentation>'), {
      "Pictures/second image.png": encodePng({width: 1, height: 1, data: Uint8Array.of(0, 0, 255, 255)})
    }), route))!;
    assert.deepEqual(pdf.extractPages().map(page => [page.width, page.height]), [[720, 540], [720, 540]]);
    const first = pdf.getPage(0).evaluateDisplayList(), second = pdf.getPage(1).evaluateDisplayList();
    assert.equal(first.images.length, 1);
    assert.deepEqual(first.images[0]!.matrix, [144, 0, 0, 72, 72, 396]);
    assert.equal(second.images.length, 1);
    assert.deepEqual(second.images[0]!.matrix, [2, 0, 0, 1, 216, 395]);
    assert.deepEqual(second.images[0]!.decodedRgba, Uint8Array.of(0, 0, 255, 255));
    assert.equal(second.glyphs.length, 0);
    assert.equal(pdf.extractText().trim(), "SLIDE 1 marker");
  });

  for (const href of ["Pictures/missing.png", "../secret.png", "/secret.png", "https://example.test/image.png", "file:///secret.png"])
    it(`rejects ODP image reference ${href} and preserves output (${route})`, async () => {
      await convert(await variant(xml => xml.replace("Pictures/quadrants.png", href)), route, href === "Pictures/missing.png" ? "Missing referenced ODT image" : "Invalid ODT image reference");
    });
}

for (const mode of ["cancel", "budget"] as const) it(`cleans ODP image storage and preserves output on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancelled ODP image conversion");
  const input = await fixture();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {
        controller.abort(failure);
        return target.publish!(...args);
      };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    }});
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.odp"], {
      filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "budget" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
  } finally { await fs.destroy(); }
});
