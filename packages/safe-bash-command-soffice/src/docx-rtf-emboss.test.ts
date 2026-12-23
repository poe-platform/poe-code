import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-rtf-emboss/wasm.json" with {type: "json"};

async function convert(input: Uint8Array, route: "command" | "file" = "command") {
  const fs = createMemoryFuseFileSystem(), original = input.slice();
  let diagnostic = "";
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "rtf", "--outdir", "/", "/input.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(input, original);
    return new TextDecoder().decode(await readFuseFile(fs, "/input.rtf"));
  } finally {await fs.destroy();}
}

function scopedRun(rtf: string, text: string, emboss: boolean) {
  const at = rtf.indexOf(text);
  assert.ok(at >= 0, `missing literal editable text: ${text}`);
  const start = rtf.lastIndexOf("{", at), delimiter = rtf.indexOf(" ", start);
  assert.ok(delimiter < at && rtf.indexOf("}", start) >= at + text.length, `text outside run group: ${text}`);
  const properties = rtf.slice(start + 1, delimiter).split("\\");
  assert.equal(properties.includes("embo"), emboss, text);
  assert.ok(!properties.includes("impr"), "emboss must not become engraving");
  return properties;
}

for (const row of reference.cases) it(`retains DOCX emboss in RTF: ${row.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-rtf-emboss/${row.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), row.sha256);
  // The reference ignores embo on reread and incorrectly reintroduces inherited
  // emboss after a direct reset. Compare enabled/off exports; obey source resets.
  if (!row.name.endsWith("inherited-reset"))
    assert.equal(row.referenceRun.split("\\").includes("embo"), row.emboss);
  const output = await convert(input), properties = scopedRun(output, "Mixed Case", row.emboss);
  assert.ok(properties.includes("fs36"));
  assert.ok(output.includes("Arial;"));
  assert.equal(output.split("\\embo").length - 1, Number(row.emboss));
  scopedRun(output, row.region === "body" ? "Header" : "Body", false);
  if (row.region !== "body") {
    const start = output.indexOf(`{\\${row.region} `);
    assert.ok(start >= 0 && start < output.indexOf("Mixed Case"));
    assert.ok(properties.includes("plain"), "story runs reset inherited RTF properties");
  }
});

it("scopes embossed runs, inherited resets and ordinary neighbors in every story", async () => {
  const encode = (value: string) => new TextEncoder().encode(value);
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const cases = [
    ["Before", "", false],
    ["Enabled", "<w:emboss/>", true],
    ["AfterEnabled", "", false],
    ["Inherited", '<w:rStyle w:val="Child"/>', true],
    ["Reset", '<w:rStyle w:val="Child"/><w:emboss w:val="0"/>', false],
    ["Off", '<w:emboss w:val="false"/>', false],
    ["After", "", false]
  ] as const;
  const paragraph = (region: string) => `<w:p>${cases.map(([text, properties]) => `<w:r><w:rPr><w:sz w:val="36"/>${properties}</w:rPr><w:t>${region}${text}</w:t></w:r>`).join("")}</w:p>`;
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${paragraph("body")}<w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
    "word/header.xml": encode(`<w:hdr ${ns}>${paragraph("header")}</w:hdr>`),
    "word/footer.xml": encode(`<w:ftr ${ns}>${paragraph("footer")}</w:ftr>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="character" w:styleId="Emboss"><w:rPr><w:emboss/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Emboss"/></w:style></w:styles>`)
  });
  const output = await convert(input);
  assert.equal(output.split("\\embo").length - 1, 6);
  for (const region of ["body", "header", "footer"]) for (const [text, , emboss] of cases)
    scopedRun(output, region + text, emboss);
});

for (const name of ["body-on", "header-inherited", "footer-inherited-reset"])
it(`keeps file API emboss output identical to command output: ${name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-rtf-emboss/${name}.docx`, import.meta.url)));
  const output = await convert(input, "file");
  scopedRun(output, "Mixed Case", !name.endsWith("reset"));
  assert.equal(output, await convert(input));
});
