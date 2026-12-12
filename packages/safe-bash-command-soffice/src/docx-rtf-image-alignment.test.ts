import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const parts = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/docx-rtf-inline-image.docx", import.meta.url))));
const media = [...parts].find(([name]) => name.startsWith("word/media/"))![1];
const baseStyle = '<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:jc w:val="right"/></w:pPr></w:style>';

// LibreOffice WASM 2.7.2 / Writer 24.8.8 reopens these editable paragraph
// controls at left, center and right within the page's content margins.
for (const route of ["command", "file"] as const) for (const [name, properties, styles, alignment] of [
  ["left", '<w:jc w:val="left"/>', "", "ql"],
  ["center", '<w:jc w:val="center"/>', "", "qc"],
  ["right", '<w:jc w:val="right"/>', "", "qr"],
  ["inherited", '<w:pStyle w:val="Child"/>', baseStyle + '<w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>', "qr"],
  ["left reset", '<w:pStyle w:val="Child"/><w:jc w:val="left"/>', baseStyle + '<w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>', "ql"],
  ["document defaults", "", '<w:docDefaults><w:pPrDefault><w:pPr><w:jc w:val="center"/></w:pPr></w:pPrDefault></w:docDefaults>', "qc"],
  ["absent", "", "", "ql"],
] as const) it(`retains ${name} inline-image paragraph alignment (${route})`, async () => {
  const sourceParts = new Map(parts);
  const paragraphs = decode(parts.get("word/document.xml")!).split("<w:p>");
  sourceParts.set("word/document.xml", encode(paragraphs.map((paragraph, index) => index === 0 ? paragraph
    : `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/>${index === 2 ? properties : '<w:jc w:val="left"/>'}</w:pPr>${paragraph}`).join("")));
  sourceParts.set("word/styles.xml", encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${styles}</w:styles>`));
  const source = createStoredZipArchive(Object.fromEntries(sourceParts)), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    const args = ["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.docx"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    const rtf = decode(await readFuseFile(fs, "/output/input.rtf")), body = rtf.split("\\pard").slice(1);
    assert.equal(body.length, 3, "no artificial blank paragraphs");
    assert.ok(body[0]!.includes("Before") && body[2]!.includes("After"));
    for (const [index, expected] of ["ql", alignment, "ql"].entries()) {
      const controls = body[index]!.split(" ")[0]!.split("\\");
      assert.deepEqual(controls.filter(control => ["ql", "qc", "qr", "qj"].includes(control)), [expected]);
      assert.ok(controls.includes("sb0") && controls.includes("sa0"), "vertical spacing unchanged");
    }
    assert.equal(rtf.split("\\pict").length, 2);
    assert.ok(!rtf.includes("\\pos") && !rtf.includes("\\shp"), "picture remains inline");
    const picture = body[1]!.indexOf("{\\pict\\pngblip\\picw40\\pich40\\picwgoal720\\pichgoal720 ");
    assert.ok(picture >= 0, "image dimensions unchanged");
    assert.deepEqual(new Uint8Array(Buffer.from(body[1]!.slice(body[1]!.indexOf(" ", picture) + 1, body[1]!.indexOf("}", picture)), "hex")), media);
  } finally {await fs.destroy();}
});
