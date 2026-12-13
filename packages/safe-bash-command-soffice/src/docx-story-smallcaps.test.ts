import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { DocxStoryContent, renderDocxStory, type DocxStoryLine } from "./docx-stories.js";
import measurements from "./fixtures/docx-story-smallcaps/metrics.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 24.8.8, converter 2.7.2: only lowercase letters
// become 80%-size capitals. Original capitals and spaces retain their size.
for (const route of ["command", "file", "async", "sync"] as const)
for (const sample of measurements.filter(sample => route === "command" || route === "sync" || sample.name.endsWith("-direct")))
it(`preserves ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-smallcaps/${sample.name}.docx`, import.meta.url)));
  const pdf = await convert(input, route);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const story = glyphs.filter(g => sample.name.includes("-header-") ? g.baselineY > 722 : sample.name.includes("-footer-") ? g.baselineY < 72 : g.baselineY > 692);
  assert.equal(story.map(g => g.unicode).join(""), sample.glyphs.map(g => g.text).join(""));
  assert.equal(story.length, sample.glyphs.length);
  for (const [index, expected] of sample.glyphs.entries()) {
    const actual = story[index]!;
    assert.ok(Math.abs(actual.fontSize - expected.size) < 0.001, `size of ${expected.text}: ${actual.fontSize} vs ${expected.size}`);
    assert.ok(Math.abs(actual.matrix[4] - expected.x) < 0.2, `x of ${expected.text}: ${actual.matrix[4]} vs ${expected.x}`);
    assert.ok(Math.abs(792 - actual.baselineY - expected.y) < 0.05, `baseline of ${expected.text}`);
  }
  const body = glyphs.filter(g => !story.includes(g));
  assert.equal(body.map(g => g.unicode).join(""), sample.name.includes("-body-") ? "Second body paragraph." : "Before X AfterSecond body paragraph.");
});

it("measures small-caps wrapping and tabs with painted glyphs while retaining source and paragraph height", () => {
  const source = "Ww éß xyz ".repeat(3), content = new DocxStoryContent(180, 500);
  const style = {smallCaps: true, size: 24, fontFamily: "Arial" as const};
  content.add(source, style); content.endLine();
  assert.equal(content.parts.filter(part => "text" in part).map(part => part.text).join(""), source + "\n");
  const actual = renderDocxStory(content.parts, 180, 500, 1, 1, "decimal", true);
  const explicit = [...source].map(text => ({text: text.replaceAll("ß", "ẞ").toUpperCase(), size: text === text.toUpperCase() ? 24 : 24 * 0.8, escapementSize: 24, fontFamily: "Arial" as const}));
  const expected = renderDocxStory([...explicit, {text: "\n"}], 180, 500, 1, 1, "decimal", true);
  const geometry = (lines: DocxStoryLine<unknown>[]) => lines.map(line => ({height: line.height, ascent: line.ascent, glyphs: line.runs.flatMap(run => "text" in run ? [...run.text].map(text => [text, run.size]) : [])}));
  assert.ok(actual.length > 1);
  assert.deepEqual(geometry(actual), geometry(expected));
  const paragraph = {alignment: "left" as const, tabStops: [{position: 144, alignment: "right" as const}]};
  const tabbed = renderDocxStory([paragraph, {text: "\tAbc xyz", ...style}, {text: "\n"}], 300, 500, 1, 1, "decimal", true);
  const expanded = renderDocxStory([paragraph, {text: "\t", size: 24}, ...[..."Abc xyz"].map(text => ({text: text.toUpperCase(), size: text === text.toUpperCase() ? 24 : 24 * 0.8, escapementSize: 24, fontFamily: "Arial" as const})), {text: "\n"}], 300, 500, 1, 1, "decimal", true);
  assert.ok(Math.abs(tabbed[0]!.runs[0]!.x - expanded[0]!.runs[0]!.x) < 0.001);
  const plain = renderDocxStory([{text: "xyz\n", size: 24}], 300, 500, 1, 1, "decimal", true);
  const small = renderDocxStory([{text: "xyz\n", size: 24, smallCaps: true}], 300, 500, 1, 1, "decimal", true);
  assert.equal(small[0]!.height, plain[0]!.height);
  assert.equal(small[0]!.ascent, plain[0]!.ascent);
});

it("preserves small-caps source and previous output when publication is cancelled", async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    controller.abort();
    return backing.publish!(...args);
  }};
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-story-smallcaps/smallCaps-context-next-header-direct.docx", import.meta.url))), previous = encode("existing PDF");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, signal: controller.signal,
      stdout: {async write() {}}, stderr: {async write() {}}
    }), {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await backing.destroy();}
});

for (const kind of ["header", "footer"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage"] as const)
it(`keeps ${kind} small-caps conversion bounded and atomic (${failure})`, async t => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-smallcaps/smallCaps-context-next-${kind}-direct.docx`, import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("existing PDF");
  let injected = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes(`${24 * 0.8} Tf`)) {
      // Force spill storage even when this small fixture fits in the page cache.
      await this.prepare();
      injected = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("small-caps storage failed");
    }
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {
      const entry = await fs.createAnonymous!(...args); opened++; scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "cancellation") await assert.rejects(operation, {name: "AbortError"});
    else if (failure === "input limit" || failure === "output limit") await assert.rejects(operation, {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    else assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    if (failure !== "input limit") {
      assert.ok(injected, "small-caps paint was reached");
      if (failure === "none") assert.ok(opened > 0, "caller-owned anonymous storage used");
    }
    assert.equal(scratch.size, 0, "all temporary handles released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
