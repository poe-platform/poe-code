import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { renderRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(margins: string, selection = "default", defaults = "", header = false) {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Body" style:family="paragraph" ${selection === "inherited" ? 'style:parent-style-name="Parent"' : selection === "explicit" ? 'style:master-page-name="Selected"' : ""}><style:paragraph-properties fo:margin-top="3pt" fo:margin-bottom="9pt"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Body">ODT marker</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:style style:name="Parent" style:family="paragraph" style:master-page-name="Selected"/>${defaults ? `<style:default-page-layout><style:page-layout-properties ${defaults}/></style:default-page-layout>` : ""}</office:styles><office:automatic-styles><style:page-layout style:name="Wrong"><style:page-layout-properties fo:page-width="8.5in" fo:page-height="11in" fo:margin="3in"/></style:page-layout><style:page-layout style:name="Layout"><style:page-layout-properties fo:page-width="10in" fo:page-height="8in" style:print-orientation="landscape" ${margins}/><style:header-style><style:header-footer-properties fo:min-height="1in"/></style:header-style></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Default" style:page-layout-name="${selection === "default" ? "Layout" : "Wrong"}"/><style:master-page style:name="Selected" style:page-layout-name="Layout">${header ? "<style:header><text:p>Header</text:p></style:header>" : ""}</style:master-page></office:master-styles></office:document-styles>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "rtf", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.rtf"]);
    const output = await readFuseFile(fs, "/input.rtf");
    let text = "";
    for await (const bytes of renderRtf(toByteSource(output), {format: "text", signal: new AbortController().signal})) text += new TextDecoder().decode(bytes);
    assert.equal(text.trim(), "ODT marker");
    return new TextDecoder().decode(output);
  } finally { await fs.destroy(); }
}
function inspect(rtf: string, size: number[], margins?: number[], landscape = false) {
  assert.equal(rtf.split("\\sectd").length, 2, rtf);
  const section = rtf.split("\\sectd")[1]!.split("\n")[0]!;
  assert.ok(section.includes(`\\pgwsxn${size[0]}\\pghsxn${size[1]}`), section);
  assert.equal(section.includes("\\lndscpsxn"), landscape);
  for (const [index, side] of ["l", "t", "r", "b"].entries()) {
    if (margins) assert.ok(section.split("\\").map(control => control.trim()).includes(`marg${side}sxn${margins[index]}`), section);
    else assert.ok(!section.includes(`\\marg${side}sxn`), section);
  }
}
for (const route of ["command", "file"] as const) {
  it(`exports the attached ODT asymmetric page margins as RTF section properties (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-page-margins/input.odt", import.meta.url)));
    inspect(await convert(input, route), [12240, 15840], [2880, 2160, 1080, 1080]);
  });
  for (const selection of ["default", "explicit", "inherited"]) it(`uses the ${selection} page layout with header space reserved separately from the page top (${route})`, async () => {
    const rtf = await convert(document('fo:margin-left="2.54cm" fo:margin-top="12.7mm" fo:margin-right="1pc" fo:margin-bottom="12.34pt"', selection, "", true), route);
    inspect(rtf, [14400, 11520], [1440, selection === "default" ? 720 : 2160, 240, 247], true);
    assert.equal(rtf.includes("\\headery720"), selection !== "default");
  });
  for (const [name, margins, defaults, expected] of [
    ["zero", 'fo:margin="0pt"', "", [0, 0, 0, 0]],
    ["normal", 'fo:margin="1in"', "", [1440, 1440, 1440, 1440]],
    ["zero override", 'fo:margin="1in" fo:margin-left="0pt"', "", [0, 1440, 1440, 1440]],
    ["default layout", 'fo:margin-left="0pt"', 'fo:margin="1in"', [0, 1440, 1440, 1440]]
  ] as const) it(`retains ${name} page margins (${route})`, async () => {
    inspect(await convert(document(margins, "default", defaults), route), [14400, 11520], [...expected], true);
  });
  it(`does not invent page margins from a header's default offsets (${route})`, async () => {
    inspect(await convert(document("", "explicit", "", true), route), [14400, 11520], undefined, true);
  });
}
for (const mode of ["cancel", "output-limit"] as const) it(`keeps source and previous output intact on page-margin ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('fo:margin="1in"'), previous = encode("previous RTF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.rtf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "rtf", "/input.odt"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() { if (mode === "cancel") setTimeout(() => controller.abort(), 0); }}, stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
  } finally { await fs.destroy(); }
});
