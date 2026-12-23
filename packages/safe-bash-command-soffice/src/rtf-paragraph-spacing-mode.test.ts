import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {RetainedRtfText} from "./retained-rtf.js";
import recorded from "./fixtures/rtf-paragraph-spacing.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
async function convert(source: string, route: "command" | "file" | "async" | "sync") {
  const input = encode(source), original = input.slice(), files = new Map([["/input.rtf", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/input.rtf"];
  if (route === "async" || route === "sync") {
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.rtf"), original);
    return files.get("/input.pdf")!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    return await readFuseFile(fs, "/input.pdf");
  } finally {await fs.destroy();}
}
function lines(bytes: Uint8Array) {
  const pdf = PdfDocument.load(bytes), result: {text: string; y: number}[] = [];
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0);
  for (const glyph of page.evaluateDisplayList().glyphs) {
    const y = Math.round((page.height - glyph.baselineY) * 100) / 100;
    if (result.at(-1)?.y !== y) result.push({text: "", y});
    result.at(-1)!.text += glyph.unicode;
  }
  return result;
}

// Exercise the retained and buffered renderers once each against recorded direct
// WASM output. DOCX export/reread loses this RTF default in the reference itself.
for (const route of ["command", "async"] as const)
for (const sample of recorded.cases)
it(`matches recorded RTF paragraph spacing ${sample.name} (${route})`, async () => {
  assert.equal(createHash("sha256").update(encode(sample.rtf)).digest("hex"), sample.inputSHA256);
  assert.deepEqual(lines(await convert(sample.rtf, route)), sample.lines);
});

for (const route of ["file", "sync"] as const)
it(`exposes RTF margin compatibility through the ${route} wrapper`, async () => {
  const sample = recorded.cases.find(sample => sample.name === "docx-asymmetric")!;
  assert.deepEqual(lines(await convert(sample.rtf, route)), sample.lines);
});

for (const route of ["command", "async"] as const)
it(`keeps RTF margin mode across groups, PARD, PLAIN and zero margins (${route})`, async () => {
  const both = recorded.cases.find(sample => sample.name === "docx-both")!;
  const html = recorded.cases.find(sample => sample.name === "docx-both-htmautsp")!;
  assert.deepEqual(lines(await convert(both.rtf.replace("\\sectd", String.raw`\sectd{\htmautsp}\pard\plain`), route)), html.lines);
  assert.deepEqual(lines(await convert(both.rtf.replace("\\sectd", String.raw`\sectd{\*\unknown\htmautsp}`), route)), both.lines);
  const plain = recorded.cases.find(sample => sample.name === "docx-plain")!;
  assert.deepEqual(lines(await convert(both.rtf.replaceAll("\\sb240\\sa240", String.raw`\sb240\sa240\sb0\sa0`), route)), plain.lines);
  const formatted = both.rtf.replace("Second paragraph.", String.raw`{\b Second} paragraph.`);
  const bytes = await convert(formatted, route), pdf = PdfDocument.load(bytes);
  assert.deepEqual(lines(bytes), both.lines);
  assert.ok(pdf.getPage(0).evaluateDisplayList().glyphs.some(glyph => glyph.fontName.includes("Bold")));
});

it("resets the document margin mode between retained RTF inputs", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  try {
    const text = new RetainedRtfText(storage, signal);
    for (const source of [String.raw`{\rtf1\htmautsp First}`, String.raw`{\rtf1 Second}`]) {
      const input = encode(source);
      await text.retain(await storage.append(input), input.length, true);
      assert.equal(text.addParaTableSpacing, !source.includes("\\htmautsp"));
    }
  } finally {await storage.close(); await fs.destroy();}
});

for (const mode of ["success", "layout failure", "cancellation"] as const)
it(`keeps RTF spacing conversion bounded and atomic on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = encode(recorded.cases.find(sample => sample.name === "docx-both")!.rtf);
  const sentinel = encode("previous PDF"), scratch = new Set<unknown>();
  let opened = 0, reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    return write.call(this, position, bytes);
  });
  const spacing = RetainedRtfText.prototype.paragraphSpacing;
  t.mock.method(RetainedRtfText.prototype, "paragraphSpacing", async function(this: RetainedRtfText, ...args: Parameters<typeof spacing>) {
    reached = true;
    if (mode === "layout failure") throw failure;
    if (mode === "cancellation") controller.abort(failure);
    return spacing.apply(this, args);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.pdf", sentinel);
    const pending = runSofficeFileCli(["--convert-to", "pdf", "/input.rtf"], {filesystem: fs, signal: controller.signal,
      stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}});
    if (mode === "success") assert.equal((await pending).exitCode, 0, diagnostic);
    else {
      if (mode === "layout failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: layout failure"), diagnostic);}
      else await assert.rejects(async () => await pending, error => error === failure);
      assert.deepEqual(await readFuseFile(backing, "/input.pdf"), sentinel);
    }
    assert.ok(reached); assert.ok(opened > 0); assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
  } finally {await backing.destroy();}
});
