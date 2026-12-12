import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument, encodePng} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const frame = '<draw:frame text:anchor-type="as-char" svg:width="48pt" svg:height="24pt"><draw:image xlink:href="image.png"/></draw:frame>';
for (const route of ["command", "sync"] as const)
for (const shape of ["inline", "block", "two", "wrap", "page"] as const)
if (route === "command" || shape !== "wrap") it(`preserves ODT paragraph picture flow: ${shape} (${route})`, async () => {
  const input = shape === "inline" || shape === "block"
    ? new Uint8Array(readFileSync(new URL(`./fixtures/odt-inline/${shape}.odt`, import.meta.url)))
    : createStoredZipArchive({
      "content.xml": encode(`<office xmlns:text="text" xmlns:draw="draw" xmlns:svg="svg" xmlns:xlink="xlink" xmlns:style="style" xmlns:fo="fo"><style:style style:name="P" style:family="paragraph"><style:paragraph-properties fo:margin-right="${shape === "wrap" ? 440 : 0}pt"/><style:text-properties fo:font-family="Arial" fo:font-size="12pt"/></style:style><text:p text:style-name="P">Before ${shape === "page" ? '<draw:frame text:anchor-type="page" svg:x="144pt" svg:y="72pt" svg:width="48pt" svg:height="24pt"><draw:image xlink:href="image.png"/></draw:frame>' : frame}${shape === "two" ? frame : ""} After</text:p></office>`),
      "image.png": encodePng({width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255)})
    });
  const fs = createMemoryFuseFileSystem(), files = new Map([["/doc.odt", input]]);
  await writeFuseFile(fs, "/doc.odt", input);
  const args = ["--headless", "--convert-to", "pdf", "/doc.odt"];
  let stderr = "";
  const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(route === "sync" ? files.get("/doc.odt") : await readFuseFile(fs, "/doc.odt"), input);
  const pdf = PdfDocument.load(route === "sync" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"));
  const page = pdf.getPage(0), {glyphs, images} = page.evaluateDisplayList();
  assert.equal(images.length, shape === "two" ? 2 : 1);
  assert.equal(glyphs.map(g => g.unicode).join("").replaceAll(" ", ""), "BeforeAfter");
  for (const image of images) assert.deepEqual(image.matrix.slice(0, 4), [48, 0, 0, 24]);
  const before = glyphs[0]!, after = glyphs.find(g => g.unicode === "A")!, image = images[0]!;
  if (shape === "inline" || shape === "two") {
    assert.equal(before.baselineY, after.baselineY);
    assert.equal(glyphs.map(g => g.unicode).join(""), "Before  After");
    assert.ok(Math.abs(image.matrix[5] - before.baselineY) < 0.1);
    if (route === "command") assert.ok(Math.abs(image.matrix[4] - 92.7) < 0.3, "WASM horizontal position includes the preceding space");
    if (route === "command" && shape === "inline") assert.ok(Math.abs(before.baselineY - (page.height - 78)) < 0.1, "WASM common baseline");
    assert.ok(after.matrix[4] > images.at(-1)!.matrix[4] + 48, "trailing space survives");
    if (shape === "two") assert.equal(images[1]!.matrix[4], image.matrix[4] + 48);
  } else if (shape === "page") {
    assert.deepEqual(image.matrix.slice(4), [144, page.height - 96]);
  } else {
    assert.ok(before.baselineY > image.matrix[5] + 24);
    assert.ok(after.baselineY < image.matrix[5]);
  }
});

for (const failure of ["limit", "cancel"] as const) it(`keeps ODT inline picture output atomic on ${failure}`, async () => {
  const {runSofficeFileCli} = await import("./index.js");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new Uint8Array(readFileSync(new URL("./fixtures/odt-inline/inline.odt", import.meta.url)));
  const previous = encode("previous PDF");
  await writeFuseFile(fs, "/doc.odt", input);
  await writeFuseFile(fs, "/doc.pdf", previous);
  await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/doc.odt"], {
    filesystem: {...fs, async read(...args) {
      const bytes = await fs.read(...args);
      if (failure === "cancel") controller.abort(new Error("cancel inline picture"));
      return bytes;
    }}, signal: controller.signal, limits: failure === "limit" ? {maxOutputBytes: 1} : {},
    stdout: {async write() {}}, stderr: {async write() {}}
  }), error => error instanceof Error && error.message.toLowerCase().includes(failure));
  assert.deepEqual(await readFuseFile(fs, "/doc.odt"), input);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
});
