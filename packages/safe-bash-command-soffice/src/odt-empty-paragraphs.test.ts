import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const document = (middle: string, properties = "") => createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="office" xmlns:text="text" xmlns:style="style" xmlns:fo="fo"><office:automatic-styles><style:default-style style:family="paragraph"><style:text-properties fo:font-size="12pt"/></style:default-style><style:style style:name="Blank" style:family="paragraph"><style:text-properties fo:font-size="24pt"/><style:paragraph-properties ${properties}/></style:style></office:automatic-styles><office:body><office:text><text:p>Alpha</text:p>${middle}<text:p>Beta</text:p><text:p>After</text:p></office:text></office:body></office:document-content>`)});
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}
for (const route of ["command", "file"] as const) {
  for (const [middle, extra] of [
    ["", 0], ["<text:p/>", 13.8], ["<text:p></text:p>", 13.8],
    ["<text:p/><text:p/>", 27.6], ["<text:p><text:span/></text:p>", 13.8],
    ['<text:p text:style-name="Blank"/>', 27.6],
    ['<text:p text:style-name="Blank"><text:span/></text:p>', 27.6],
    ["<text:span/>", 0]
  ] as const) it(`retains empty ODT paragraph height: ${middle} (${route})`, async () => {
    const pdf = await convert(document(middle), route);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "AlphaBetaAfter");
    assert.ok(Math.abs(glyphs[0]!.baselineY - glyphs[5]!.baselineY - 13.8 - extra) < 0.002);
    assert.ok(Math.abs(glyphs[5]!.baselineY - glyphs[9]!.baselineY - 13.8) < 0.002);
  });
  it(`retains empty paragraph margins (${route})`, async () => {
    const pdf = await convert(document('<text:p text:style-name="Blank"/>', 'fo:margin-top="6pt" fo:margin-bottom="9pt"'), route);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.ok(Math.abs(glyphs[0]!.baselineY - glyphs[5]!.baselineY - 56.4) < 0.002);
  });
  it(`retains empty paragraph page break and height (${route})`, async () => {
    const pdf = await convert(document('<text:p text:style-name="Blank"/>', 'fo:break-before="page"'), route);
    assert.equal(pdf.pageCount, 2);
    const control = await convert(document(""), route);
    const top = control.getPage(0).evaluateDisplayList().glyphs[0]!.baselineY;
    const second = pdf.getPage(1).evaluateDisplayList().glyphs;
    assert.equal(second.map(g => g.unicode).join(""), "BetaAfter");
    assert.ok(Math.abs(top - second[0]!.baselineY - 27.6) < 0.002);
  });
}

for (const route of ["command", "file"] as const) it(`matches supplied empty paragraph WASM baselines (${route})`, async () => {
  const pdf = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-layout-empty.odt", import.meta.url))), route);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "AlphaBetaAfter");
  for (const [index, top] of [[0, 65.25], [5, 92.85], [9, 106.65]] as const)
    assert.ok(Math.abs(page.height - glyphs[index]!.baselineY - top) < 0.15);
});

for (const failure of ["input", "output", "cancel"] as const) it(`preserves empty paragraph source and destination on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="Blank"/>'), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel empty paragraph conversion");
    const command = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});
