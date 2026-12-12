import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const slide = (text: string, hidden = false) => `<draw:page${hidden ? ' presentation:visibility="hidden"' : ''}>${text ? `<draw:frame draw:style-name="Neutral"><draw:text-box><text:p>${text}</text:p></draw:text-box></draw:frame>` : ''}<presentation:notes><text:p>NOTES</text:p></presentation:notes></draw:page>`;
for (const mode of ["sync", "async", "retained", "command"] as const)
for (const markers of [["SLIDE1", "SLIDE2"], ["SAME", "", "SAME"], ["", "LAST", ""]])
it(`keeps ODP slide boundaries and source bytes (${mode}, ${JSON.stringify(markers)})`, async () => {
  const input = createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="office" xmlns:draw="draw" xmlns:text="text" xmlns:presentation="presentation" xmlns:style="style"><office:automatic-styles><style:style style:name="Neutral" style:family="graphic"><style:graphic-properties draw:fill="none" draw:stroke="none"/></style:style></office:automatic-styles><office:body><office:presentation>${slide("HIDDEN", true)}${markers.map(marker => slide(marker)).join("")}${slide("HIDDEN", true)}</office:presentation></office:body></office:document-content>`)});
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/deck.odp", input]]);
  await writeFuseFile(fs, "/deck.odp", input);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/deck.odp"];
  let stderr = "";
  const stdout = {async write() {}}, errors = {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }};
  const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files) : mode === "retained"
    ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr: errors})
    : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr: errors});
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  const memory = mode === "sync" || mode === "async";
  assert.deepEqual(memory ? files.get("/deck.odp") : await readFuseFile(fs, "/deck.odp"), original);
  const pdf = PdfDocument.load(memory ? files.get("/deck.pdf")! : await readFuseFile(fs, "/deck.pdf"));
  assert.equal(pdf.pageCount, markers.length);
  for (const [page, marker] of markers.entries()) assert.equal(pdf.getPage(page).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), marker);
  if (!memory) assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["deck.odp", "deck.pdf"]);
});

it("matches the two slide pages in the LibreOffice WASM reference", async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/odp-pages/two-slides.odp", import.meta.url)));
  const reference = PdfDocument.load(new Uint8Array(readFileSync(new URL("./fixtures/odp-pages/wasm.pdf", import.meta.url))));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/deck.odp", input);
  let stderr = "";
  const result = await runSofficeFileCli(["--headless", "--convert-to", "pdf", "--outdir", "/", "/deck.odp"], {
    filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(fs, "/deck.odp"), input);
  const pdf = PdfDocument.load(await readFuseFile(fs, "/deck.pdf"));
  assert.equal(pdf.pageCount, 2);
  assert.equal(pdf.pageCount, reference.pageCount);
  for (let page = 0; page < pdf.pageCount; page++) assert.equal(
    pdf.getPage(page).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""),
    reference.getPage(page).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join("")
  );
});

for (const mode of ["cancel", "budget"] as const) it(`keeps ODP output atomic on ${mode}`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/odp-pages/two-slides.odp", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancelled"), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/deck.odp", input); await writeFuseFile(fs, "/deck.pdf", previous);
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {
      controller.abort(failure); return target.publish!(...args);
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/deck.odp"], {filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write() {}}}), error => mode === "budget" ? error instanceof RangeError : error === failure);
  assert.deepEqual(await readFuseFile(fs, "/deck.odp"), input);
  assert.deepEqual(await readFuseFile(fs, "/deck.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["deck.odp", "deck.pdf"]);
});
