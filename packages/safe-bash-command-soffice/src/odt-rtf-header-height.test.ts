import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';

async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.odt", input);
  const args = ["--headless", "--convert-to", "rtf", "/input.odt"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
  });
  assert.equal(result.exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  return new TextDecoder().decode(await readFuseFile(fs, "/input.rtf"));
}

// LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2) keeps the
// header baseline at 46.30pt and the body at 82.30/118.30pt for these inputs.
for (const route of ["command", "file"] as const) for (const height of [0, 36, 72]) it(`reserves the supplied ${height}pt header minimum without moving the header (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-rtf-header-height${height}.odt`, import.meta.url)));
  const rtf = await convert(input, route);
  assert.ok(rtf.includes(`\\margtsxn${(36 + height) * 20}`), rtf);
  assert.equal(rtf.includes("\\headery720"), height > 0, rtf);
  for (const control of ["\\pgwsxn12240", "\\pghsxn15840", "\\marglsxn1080", "\\margrsxn1080", "\\margbsxn1080", "\\fs22\\f0 ODT marker"])
    assert.ok(rtf.includes(control), control + ": " + rtf);
  assert.equal(rtf.includes("Header marker"), height > 0);
});

for (const inherited of [false, true]) for (const visible of [false, true]) it(`resolves only the selected header minimum (inherited=${inherited}, visible=${visible})`, async () => {
  const headerStyle = '<style:header-style><style:header-footer-properties fo:min-height="72pt" fo:margin-bottom="0pt"/></style:header-style>';
  const input = createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Next" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style></office:automatic-styles><office:body><office:text><text:p>First</text:p><text:p text:style-name="Next">Second</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:automatic-styles>
      <style:default-page-layout><style:header-style><style:header-footer-properties fo:min-height="${inherited ? 72 : 200}pt"/></style:header-style></style:default-page-layout>
      <style:page-layout style:name="Wrong"><style:header-style><style:header-footer-properties fo:min-height="300pt"/></style:header-style></style:page-layout>
      <style:page-layout style:name="Selected"><style:page-layout-properties fo:margin-top="0pt" fo:margin-left="18pt" fo:margin-right="27pt" fo:margin-bottom="45pt"/>${inherited ? "" : headerStyle}</style:page-layout>
    </office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Selected"><style:header style:display="${visible}"><text:p>Header<text:line-break/>Second line</text:p></style:header></style:master-page></office:master-styles></office:document-styles>`)
  });
  const rtf = await convert(input, "command");
  for (const control of [`\\margtsxn${visible ? 1440 : 0}`, "\\marglsxn360", "\\margrsxn540", "\\margbsxn900", "\\page\n"])
    assert.ok(rtf.includes(control), control + ": " + rtf);
  assert.equal(rtf.includes("\\headery0"), visible);
  assert.equal(rtf.includes("Header\\line Second line"), visible);
});

it("keeps tall header text available to expand beyond its authored minimum", async () => {
  const input = createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:body><office:text><text:p>Body</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:margin="36pt"/><style:header-style><style:header-footer-properties fo:min-height="1pt" fo:margin-bottom="0pt"/></style:header-style></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"><style:header><text:p>One<text:line-break/>Two<text:line-break/>Three</text:p></style:header></style:master-page></office:master-styles></office:document-styles>`)
  });
  const rtf = await convert(input, "file");
  assert.ok(rtf.includes("\\margtsxn740\\headery720"), rtf);
  assert.ok(rtf.includes("One\\line Two\\line Three\\par}"), rtf);
});
