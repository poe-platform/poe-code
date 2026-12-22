import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {PDFDocument} from "pdf-lib";
import {RetainedRtfText} from "./retained-rtf.js";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import reference from "./fixtures/rtf-pdf-dropdown/expected.json" with {type: "json"};
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/rtf-pdf-dropdown/${name}.rtf`, import.meta.url)));
async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync") {
  const original = input.slice(), args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.rtf"];
  if (route === "async" || route === "sync") {
    const files = new Map([["/input.rtf", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.rtf"), original);
    return files.get("/output/input.pdf")!;
  }
  const fs = createMemoryFuseFileSystem();
  let diagnostic = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    return await readFuseFile(fs, "/output/input.pdf");
  } finally {await fs.destroy();}
}

// Recorded direct RTF PDF output from @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. The selected list entry
// replaces stale/empty cached text; these legacy controls produce no widget.
for (const sample of reference.cases) {
  it(`renders the selected RTF dropdown entry in ${sample.name}`, async () => {
    const input = fixture(sample.name);
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSha256);
    const output = await convert(input, "command"), display = PdfDocument.load(output).getPage(0).evaluateDisplayList();
    assert.equal(display.glyphs.map(g => g.unicode).join(""), sample.text);
    assert.equal(display.annotations.length, sample.annotations);
    assert.equal((await PDFDocument.load(output)).getForm().getFields().length, 0);
  });
}
for (const route of ["file", "async", "sync"] as const) it(`renders the selected RTF dropdown through ${route}`, async () => {
  const output = await convert(fixture("stale"), route);
  assert.equal(PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(""),
    "Before Sam AfterUnchanged ordinary text.");
});

it("lays out selected text like ordinary text without changing the following text", async () => {
  const source = new TextDecoder().decode(fixture("stale"));
  const field = source.slice(source.indexOf("{\\field"), source.indexOf(" After\\par"));
  const plain = new TextEncoder().encode(source.replace(field, "Sam"));
  const selected = PdfDocument.load(await convert(fixture("stale"), "command"));
  const control = PdfDocument.load(await convert(plain, "command"));
  assert.deepEqual(selected.getPage(0).evaluateDisplayList().glyphs, control.getPage(0).evaluateDisplayList().glyphs);
});

for (const mode of ["cancel", "storage", "budget"] as const) it(`preserves source and destination and closes dropdown storage on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const input = fixture("stale"), sentinel = new TextEncoder().encode("existing output"), reason = new Error("dropdown cancelled");
  let injected = false, diagnostic = "";
  const read = PagedStorage.prototype.read;
  if (mode !== "budget") t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    const bytes = await read.call(this, position, length);
    if (new TextDecoder().decode(bytes) === "Sam") {
      injected = true;
      if (mode === "cancel") controller.abort(reason);
      else throw new Error("dropdown storage failed");
    }
    return bytes;
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    await writeFuseFile(fs, "/input.pdf", sentinel);
    const conversion = runSofficeFileCli(["--convert-to", "pdf", "/input.rtf"], {filesystem, signal: controller.signal,
      limits: mode === "budget" ? {maxOutputBytes: 1} : {}, stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    if (mode === "cancel") await assert.rejects(conversion, error => error === reason);
    else if (mode === "budget") await assert.rejects(conversion, /limit/i);
    else {assert.equal((await conversion).exitCode, 1); assert.ok(diagnostic.includes("storage"), diagnostic);}
    if (mode !== "budget") assert.equal(injected, true);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), sentinel);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
  } finally {await fs.destroy();}
});

it("streams a selected Unicode label across retained storage chunks", async t => {
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  const source = new TextDecoder().decode(fixture("stale")).replace("ffl Sam", "ffl " + String.raw`\u233?`.repeat(2200));
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  try {
    const input = new TextEncoder().encode(source), position = await storage.append(input);
    const retained = new RetainedRtfText(storage, signal), snapshot = await retained.retain(position, input.length, true);
    const decoder = new TextDecoder();
    let text = "";
    for (let block = 0; block < snapshot.count; block++) {
      for await (const bytes of retained.streamBlock(snapshot, block)) text += decoder.decode(bytes, {stream: true});
    }
    text += decoder.decode();
    assert.equal(text, "Before " + "é".repeat(2200) + " AfterUnchanged ordinary text.");
  } finally {await storage.close(); await fs.destroy();}
});

it("uses the selected entry in header text as well as body text", async () => {
  const source = new TextDecoder().decode(fixture("stale"));
  const field = source.slice(source.indexOf("{\\field"), source.indexOf(" After\\par"));
  const input = new TextEncoder().encode(source.replace("\\pard\\plain", `{\\header Before ${field} After\\par}\\pard\\plain`));
  const pdf = PdfDocument.load(await convert(input, "command"));
  const text = pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join("");
  assert.equal(text.split("Before Sam After").length, 3, text);
});
