import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "rtf", "/input.odt"];
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    return new TextDecoder().decode(await readFuseFile(fs, "/input.rtf"));
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM 24.8.8 output: footer baselines 735.65/681.65pt,
// body baseline 64.30pt, with 283 twips reserved for the default 5mm footer.
for (const route of ["command", "file"] as const) for (const bottom of [54, 108]) {
  it(`preserves the supplied ${bottom}pt footer distance (${route})`, async () => {
    const fixture = bottom === 54 ? "arial11" : "bottom108";
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-footer-${fixture}.odt`, import.meta.url)));
    const rtf = await convert(input, route);
    for (const control of [`\\footery${bottom * 20}`, `\\margbsxn${bottom * 20 + 283}`,
      "\\pgwsxn12240", "\\pghsxn15840", "\\margtsxn1080", "\\marglsxn1080", "\\margrsxn1080", "\\fs22\\f0 BODY marker"])
      assert.ok(rtf.includes(control), control + ": " + rtf);
    const footer = rtf.slice(rtf.indexOf("{\\footer"), rtf.indexOf("{\\pard", rtf.indexOf("{\\footer") + 1));
    assert.ok(footer.includes("\\f0 "), footer);
    assert.ok(footer.includes("\\fs22 "), footer);
    assert.ok(footer.includes("FOOTER marker"), footer);
    assert.ok(!footer.includes("BODY marker"), footer);
  });
}

for (const height of [720, 900]) for (const bottom of [0, 45, 108]) for (const visible of [false, true]) {
  it(`anchors the footer to a ${height}pt page with ${bottom}pt bottom margin (visible=${visible})`, async () => {
    const input = createStoredZipArchive({
      "content.xml": encode(`<office:document-content ${ns}><office:body><office:text><text:p>Body</text:p></office:text></office:body></office:document-content>`),
      "styles.xml": encode(`<office:document-styles ${ns}><office:automatic-styles>
        <style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="612pt" fo:page-height="${height}pt" fo:margin-top="27pt" fo:margin-bottom="${bottom}pt"/>
        <style:footer-style><style:header-footer-properties fo:min-height="36pt"/></style:footer-style></style:page-layout>
        </office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"><style:footer style:display="${visible}"><text:p>Footer</text:p></style:footer></style:master-page></office:master-styles></office:document-styles>`)
    });
    const rtf = await convert(input, "command");
    assert.ok(rtf.includes(`\\pghsxn${height * 20}`), rtf);
    assert.ok(rtf.includes("\\margtsxn540"), rtf);
    assert.ok(rtf.includes(`\\margbsxn${(bottom + (visible ? 36 : 0)) * 20}`), rtf);
    assert.equal(rtf.includes(`\\footery${bottom * 20}`), visible, rtf);
    assert.equal(rtf.includes("{\\footer"), visible, rtf);
  });
}
