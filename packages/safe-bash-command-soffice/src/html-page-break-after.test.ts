import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import cases from "./html-page-break-after-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, with pinned reference fonts.
// Page ownership only: explicit auto resets also change Writer's page margins.
for (const reference of cases) test(`HTML after-break matches recorded WASM pages: ${reference.name}`, () => {
  const input = new TextEncoder().encode(reference.html), original = input.slice();
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const files = new Map([["/input.html", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, reference.pages.length);
  assert.deepEqual(pdf.extractPages().map(page => page.blocks.flatMap(block => block.lines.map(line => line.text))), reference.pages);
  assert.deepEqual(input, original);
});

test("HTML after-break declarations respect precedence and retain paragraph/run styling", () => {
  const body = (style: string) => `<p id="target" style="margin-left:12pt;${style}"><b>Bold</b> <i>italic</i></p><p>After</p>`;
  const plain = parseHtmlBlocks(body(""));
  for (const style of [
    "page-break-after:always!important;page-break-after:auto",
    "page-break-after:auto;page-break-after:always",
    "PAGE-BREAK-AFTER:/* comment */ALWAYS",
    "page-break-after:always;page-break-after:invalid",
    "page-break-after:auto!important;page-break-after:always!important",
    "page-break-after:left", "page-break-after:right",
  ]) {
    const blocks = parseHtmlBlocks(body(style));
    assert.deepEqual(blocks.map(block => block.kind), ["paragraph", "pageBreakBefore", "paragraph"], style);
    assert.deepEqual(blocks.filter(block => block.kind !== "pageBreakBefore"), plain, style);
  }
  for (const style of [
    "page-break-after:always;page-break-after:auto",
    "page-break-after:auto!important;page-break-after:always",
    "page-break-after:always auto", "page-break-after:invalid", "page-break-after:1",
  ]) assert.deepEqual(parseHtmlBlocks(body(style)), plain, style);
  assert.deepEqual(parseHtmlBlocks('<p style="page-break-after:always">Last</p>').map(block => block.kind), ["paragraph"]);
});

test("HTML conditional boundaries do not insert blank paragraphs in text output", () => {
  for (const args of [["--cat"], ["--convert-to", "txt"]]) {
    const input = new TextEncoder().encode('<p style="page-break-after:always">Before</p><p id="target">Target</p><a name="after"></a><p>After</p>');
    const files = new Map([["/input.html", input]]);
    const result = runSofficeCliSync([...args, "/input.html"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(args[0] === "--cat" ? result.stdout : new TextDecoder().decode(files.get("/input.txt")), "Before\nTarget\nAfter\n");
  }
});

for (const route of ["command", "file", "async"] as const) test(`HTML after-break preserves input and publishes the expected pages (${route})`, async () => {
  const input = new TextEncoder().encode('<p style="page-break-after:always">Before</p><p style="page-break-after:always">After</p>');
  const original = input.slice(), files = new Map([["/input.html", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.html", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.html"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = route === "async" ? await runSofficeCli(args, files) : route === "file"
      ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    const pdf = PdfDocument.load(route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.deepEqual(pdf.extractPages().map(page => page.blocks.flatMap(block => block.lines.map(line => line.text))), [["Before"], ["After"]]);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(),
      route === "async" ? ["input.html"] : ["input.html", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const skip of [true, false]) test(`HTML side after-breaks do not add parity blanks with IsSkipEmptyPages=${skip}`, () => {
  for (const reference of cases.filter(value => value.name.startsWith("html-page-sides-after-"))) {
    const files = new Map([["/input.html", new TextEncoder().encode(reference.html)]]);
    const result = runSofficeCliSync(["--convert-to", `pdf:writer_pdf_Export:${JSON.stringify({IsSkipEmptyPages: skip})}`, "/input.html"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    assert.deepEqual(pdf.extractPages().map(page => page.blocks.flatMap(block => block.lines.map(line => line.text))), reference.pages);
  }
});

for (const failure of ["input limit", "output limit", "cancel"] as const) test(`HTML after-break PDF output stays atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel HTML after-break");
  const input = new TextEncoder().encode(cases.find(value => value.name === "html-input-break-after-consecutive")!.html);
  const previous = new TextEncoder().encode("previous PDF"), handles = new Set<unknown>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.html", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.html"], {
      filesystem, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: input.length - 1} : failure === "output limit" ? {maxOutputBytes: 1} : {},
      stderr: {async write() {}}, stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}
    }), failure === "cancel" ? reason : {name: "RangeError"});
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.pdf"]);
  } finally {await fs.destroy();}
});
