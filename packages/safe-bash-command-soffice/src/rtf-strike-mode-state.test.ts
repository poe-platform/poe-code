import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import cases from "./fixtures/rtf-strike-mode-state.json" with {type: "json"};

// Recorded LibreOffice WASM 24.8.8 / converter 2.7.2 character modes.
// Native RTF and saved DOCX rereads agree; geometry is not rebaselined here.
for (const route of ["command", "sync"] as const) for (const sample of cases)
it(`retains RTF strike modes and first-presence order: ${sample.name} (${route})`, async () => {
  const input = new TextEncoder().encode(sample.input), original = input.slice();
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.rtf"];
  let output: Uint8Array;
  if (route === "sync") {
    const files = new Map([["/input.rtf", input]]), result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.rtf"), original);
    output = files.get("/output/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.rtf", input);
      let stderr = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
      output = await readFuseFile(fs, "/output/input.pdf");
    } finally {await fs.destroy();}
  }
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0).evaluateDisplayList();
  const actual: Record<string, [string, string][]> = {};
  for (const glyph of page.glyphs) {
    const host = glyph.baselineY > 720 ? "header" : glyph.baselineY < 72 ? "footer" : "body";
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2, levels = new Set<number>();
    for (const path of page.paths) {
      assert.equal(path.segments.length, 2);
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.equal(start.y, end.y);
      if (start.x <= middle && middle <= end.x && glyph.baselineY < start.y && start.y < glyph.baselineY + glyph.fontSize / 2)
        levels.add(start.y);
    }
    assert.ok(levels.size <= 2, "single/double strike preserves distinct stroke levels");
    const mode = levels.size === 2 ? "double" : levels.size === 1 ? "single" : "none";
    (actual[host] ??= []).push(...[...glyph.unicode].map(character => [character, mode] as [string, string]));
  }
  const expected = Object.fromEntries(Object.entries(sample.states).map(([host, runs]) =>
    [host, runs.flatMap(([text, mode]) => [...text!].map(character => [character, mode]))]));
  assert.deepEqual(actual, expected, "every character retains its recorded body/story strike mode");
});

it("restores dormant strike modes through deep retained groups with bounded I/O", async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", function(this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384); return write.call(this, position, bytes);
  });
  const input = new TextEncoder().encode(String.raw`{\rtf1\ansi{\fonttbl{\f0 Arial;}}\f0\fs24\strike\striked1 `
    + "{".repeat(256) + String.raw`\striked0 X` + "}".repeat(256) + String.raw`Y\striked0 Z}`);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.rtf"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const page = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
    assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), "XYZ");
    assert.deepEqual(page.glyphs.map(glyph => {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      return new Set(page.paths.flatMap(path => {
        const [start, end] = path.segments;
        assert.ok(start?.kind === "move" && end?.kind === "line");
        return start.x <= middle && middle <= end.x ? [start.y] : [];
      })).size;
    }), [1, 2, 1]);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});
