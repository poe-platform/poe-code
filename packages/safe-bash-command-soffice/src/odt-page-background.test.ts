import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {decodePngImage} from "@poe-code/image-ast";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeFileCli} from "./index.js";

async function convert(input: Uint8Array, route: "command" | "file", range?: string) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", range ? `pdf:writer_pdf_Export:${JSON.stringify({PageRange: {type: "string", value: range}})}` : "pdf", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}

const ns = 'xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo"';
function document(color: string, selected = false, inherited = false) {
  const encode = (value: string) => new TextEncoder().encode(value);
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Body" style:family="paragraph" ${selected ? inherited ? 'style:parent-style-name="Parent"' : 'style:master-page-name="Selected"' : ""}/></office:automatic-styles><office:body><office:text><text:p text:style-name="Body">${"Visible text<text:line-break/>".repeat(60)}</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:style style:name="Parent" style:family="paragraph" style:master-page-name="Selected"/></office:styles><office:automatic-styles><style:page-layout style:name="Plain"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="54pt" ${selected ? 'fo:background-color="#ff0000"' : color}/></style:page-layout><style:page-layout style:name="Paint"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="54pt" ${color}/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Default" style:page-layout-name="Plain"/><style:master-page style:name="Selected" style:page-layout-name="Paint"/></office:master-styles></office:document-styles>`)
  });
}

function assertBackground(page: ReturnType<PdfDocument["getPage"]>, painted: boolean) {
  assert.deepEqual([page.width, page.height], [612, 792]);
  const paths = page.evaluateDisplayList().paths;
  assert.equal(paths.length, painted ? 1 : 0, "only the page receives shading");
  if (painted) {
    assert.deepEqual(paths[0]!.fillColor, {r: 1, g: 1, b: 0});
    assert.deepEqual(paths[0]!.segments, [{kind: "rect", x: 0, y: 0, width: 612, height: 792}]);
  }
}

for (const route of ["command", "file"] as const) {
  it(`preserves the supplied solid page background (${route})`, async () => {
    const read = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/odt-page-background/odt-paint-${name}.odt`, import.meta.url)));
    const plain = await convert(await read("plain"), route), marked = await convert(await read("page-fill"), route);
    assert.equal(marked.pageCount, 1);
    assertBackground(plain.getPage(0), false);
    assertBackground(marked.getPage(0), true);
    const raster = decodePngImage(marked.getPage(0).renderToPng({scale: 1}));
    assert.deepEqual(Array.from(raster.data.slice(0, 4)), [255, 255, 0, 255], "margin is yellow");
    assert.ok(raster.data.some((value, index) => index % 4 === 0 && value < 80 && raster.data[index + 1]! < 80), "text remains visible above the background");
    assert.deepEqual(marked.getPage(0).evaluateDisplayList().glyphs, plain.getPage(0).evaluateDisplayList().glyphs);
  });
  for (const selection of ["default", "direct", "inherited"] as const) it(`repeats the ${selection} master background without moving content (${route})`, async () => {
    const selected = selection !== "default", inherited = selection === "inherited";
    const plain = await convert(document("", selected, inherited), route);
    const marked = await convert(document('fo:background-color="#ffff00"', selected, inherited), route);
    const transparent = await convert(document('fo:background-color="transparent"', selected, inherited), route);
    assert.ok(marked.pageCount > 1);
    assert.equal(marked.pageCount, plain.pageCount);
    assert.equal(transparent.pageCount, plain.pageCount);
    for (let index = 0; index < marked.pageCount; index++) {
      assertBackground(marked.getPage(index), true);
      assertBackground(plain.getPage(index), false);
      assertBackground(transparent.getPage(index), false);
      assert.deepEqual(marked.getPage(index).evaluateDisplayList().glyphs, plain.getPage(index).evaluateDisplayList().glyphs);
    }
  });
}

for (const failure of ["input", "output", "cancel"] as const) it(`preserves page background source and destination on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('fo:background-color="#ffff00"'), previous = new TextEncoder().encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel page background conversion");
    const command = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});

