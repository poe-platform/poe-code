import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { RetainedRtfText } from "./retained-rtf.js";

// Per-page lines recorded from LibreOffice WASM 2.7.2. No authored page break.
const fixtures = JSON.parse(readFileSync(new URL("./fixtures/rtf-keep-next.json", import.meta.url), "utf8")) as {name: string; input: string; pages: string[][]}[];
const zeroFixtures = JSON.parse(readFileSync(new URL("./fixtures/rtf-keep-next-zero.json", import.meta.url), "utf8")) as {cases: typeof fixtures};
const encode = (value: string) => new TextEncoder().encode(value);
const routes = ["sync", "file", "async", "command"] as const;
async function convert(source: string, route: typeof routes[number], size = [300, 320]) {
  const input = encode(source), original = input.slice();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.rtf"];
  let output: Uint8Array;
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.rtf", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.rtf"), original);
    output = files.get("/output/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.rtf", input);
      let stderr = "";
      const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
      output = await readFuseFile(fs, "/output/input.pdf");
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.rtf", "output"]);
    } finally { await fs.destroy(); }
  }
  const pdf = PdfDocument.load(output);
  return Array.from({length: pdf.pageCount}, (_, index) => {
    const page = pdf.getPage(index), lines = new Map<number, string>();
    assert.equal(page.width, size[0]); assert.equal(page.height, size[1]);
    for (const glyph of page.evaluateDisplayList().glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
    return [...lines.values()];
  });
}

for (const route of routes) for (const fixture of fixtures) {
  if ((route === "async" || route === "command") && fixture.name !== "group" && fixture.name !== "reset") continue;
  it(`matches recorded RTF keep-with-next pagination: ${fixture.name} (${route})`, async () => {
    assert.deepEqual(await convert(fixture.input, route), fixture.pages);
  });
}

for (const route of routes) for (const fixture of zeroFixtures.cases) {
  if ((route === "async" || route === "command") && fixture.name !== "docx-loose") continue;
  for (const parameter of [0, 1]) it(`matches recorded keepn${parameter} page text: ${fixture.name} (${route})`, async () => {
    const pages = await convert(fixture.input.replace(String.raw`\keepn0`, String.raw`\keepn${parameter}`), route, [612, 792]);
    // The recorded comparison isolates page placement, not glyph geometry or wrapping.
    assert.deepEqual(pages.map(page => page.join(" ").split(" ").filter(Boolean)), fixture.pages.map(page => page.join(" ").split(" ").filter(Boolean)));
  });
}

for (const route of ["sync", "file"] as const) {
  for (const [name, control, kept] of [["explicit on", String.raw`\keepn1`, true], ["zero enables flag", String.raw`\keepn0`, true], ["zero retains flag", String.raw`\keepn\keepn0`, true], ["plain retains paragraph flag", String.raw`\keepn0\plain\f0\fs24`, true], ["hidden flag", String.raw`{\*\unknown\keepn0}`, false]] as const) {
    it(`resolves ${name} before PDF pagination (${route})`, async () => {
      const plain = fixtures.find(fixture => fixture.name === "plain")!;
      assert.deepEqual(await convert(plain.input.replace("Target short paragraph", `${control}{}Target short paragraph`), route), fixtures.find(fixture => fixture.name === (kept ? "on" : "plain"))!.pages);
    });
  }
}

it("restores keep-with-next paragraph state from bounded group storage and isolates subsequent inputs", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  try {
    const input = encode(String.raw`{\rtf1 Ordinary\par ${"{".repeat(260)}\keepn0 Inner\par${"}".repeat(260)}Restored\par\keepn0 Outer\par ${"{".repeat(260)}\pard Reset\par${"}".repeat(260)}Kept\line continuation\par\pard Last}`);
    const text = new RetainedRtfText(storage, signal), position = await storage.append(input);
    const snapshot = await text.retain(position, input.length, true);
    assert.equal(snapshot.count, 7);
    assert.deepEqual(await Promise.all(Array.from({length: snapshot.count}, (_, index) => text.keepNext(snapshot, index))), [false, true, false, true, false, true, false]);
    const other = encode(String.raw`{\rtf1 Ordinary}`), next = await text.retain(await storage.append(other), other.length, true);
    assert.equal(await text.keepNext(next, 0), false);
    assert.deepEqual(new Uint8Array(await storage.read(position, input.length)), input);
  } finally { await storage.close(); await fs.destroy(); }
});

for (const failure of ["cancel", "output-limit"] as const) it(`preserves keep-with-next RTF source, output sentinel and cleanup on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), cancelled = new Error("cancel kept RTF");
  const input = encode(fixtures.find(fixture => fixture.name === "on")!.input.replace(String.raw`\keepn `, String.raw`\keepn0 `)), previous = encode("previous output");
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.rtf"], {
      filesystem: fs, signal: controller.signal, limits: failure === "output-limit" ? {maxOutputBytes: 100} : {},
      inputBudget: {check() {if (failure === "cancel") setTimeout(() => controller.abort(cancelled), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => failure === "cancel" ? error === cancelled : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
  } finally { await fs.destroy(); }
});
