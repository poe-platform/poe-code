import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import cases from "./html-heading-page-break-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, with pinned reference fonts.
// Compare page ownership, not full typography or raster parity with Writer.
for (const reference of cases) test(`HTML heading before-break matches recorded WASM pages: ${reference.name}`, () => {
  const input = new TextEncoder().encode(reference.html), original = input.slice();
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const files = new Map([["/input.html", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.deepEqual(pdf.extractPages().map(page => page.blocks.flatMap(block => block.lines.map(line => line.text))), reference.pages);
  assert.deepEqual(input, original);
});

test("HTML heading before-break retains heading and run styling", () => {
  const body = (style: string) => '<p>Before</p>' +
    `<h2 id="target" style="margin-left:12pt;${style}"><b>Bold</b> <i>italic</i></h2><p>After</p>`;
  const plain = parseHtmlBlocks(body(""));
  const blocks = parseHtmlBlocks(body("page-break-before:always"));
  assert.deepEqual(blocks.map(block => block.kind), ["paragraph", "pageBreakBefore", "heading", "paragraph"]);
  assert.deepEqual(blocks.filter(block => block.kind !== "pageBreakBefore"), plain);
  assert.deepEqual(parseHtmlBlocks(body("page-break-before:always;page-break-before:auto")), plain);
});

test("soffice command moves the heading and following paragraph to page two", async () => {
  const reference = cases.find(sample => sample.name === "h2")!;
  const input = new TextEncoder().encode(reference.html), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.html", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
    assert.deepEqual(pdf.extractPages().map(page => page.blocks.flatMap(block => block.lines.map(line => line.text))), reference.pages);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  } finally {await fs.destroy();}
});
