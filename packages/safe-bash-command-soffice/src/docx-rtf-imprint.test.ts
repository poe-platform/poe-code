import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/docx-rtf-imprint/wasm.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
function scopedRun(rtf: string, text: string) {
  const at = rtf.indexOf(text);
  assert.ok(at >= 0, `missing authored text: ${text}`);
  const start = rtf.lastIndexOf("{", at);
  assert.equal(rtf.indexOf("}", at), at + text.length, "text stays in its own run group");
  return rtf.slice(start + 1, at).trim().split("\\");
}

for (const row of recorded.cases) it(`preserves recorded WASM RTF imprint: ${row.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-rtf-imprint/${row.name}.docx`, import.meta.url)));
  const original = input.slice(), fs = createMemoryFuseFileSystem(), outputs: Uint8Array[] = [];
  assert.equal(createHash("sha256").update(input).digest("hex"), row.sha256);
  const reference = scopedRun(row.referenceRun, "Mixed Case");
  const enabled = row.enabled;
  if (row.mode !== "inherited-reset") assert.equal(reference.includes("impr"), enabled);
  if (enabled) assert.equal(row.propertyOnlyRepairFullPageExact, true);
  try {
    await writeFuseFile(fs, "/source.docx", input);
    for (const route of ["command", "file"] as const) {
      let diagnostic = "";
      const io = {signal: new AbortController().signal, stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
      const args = ["--headless", "--convert-to", "rtf", "--outdir", "/", "/source.docx"];
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
      assert.equal(result.exitCode, 0, diagnostic);
      assert.equal(diagnostic, "");
      const output = await readFuseFile(fs, "/source.rtf"), rtf = decode(output), properties = scopedRun(rtf, "Mixed Case");
      outputs.push(output);
      assert.equal(properties.includes("impr"), enabled, `${route}: imprint matches recorded export or direct DOCX reset control`);
      for (const property of ["f1", "fs36", "cf1", "kerning0"]) assert.ok(properties.includes(property), property);
      assert.ok(rtf.includes("Arial;"));
      if (row.story !== "body") assert.ok(properties.includes("plain"));
      // The attached property-only repair establishes that this control alone
      // restores the page. Normalize current main’s explicit default spacing
      // and empty-run font resets, keeping visible run fonts/sizes checked above.
      assert.equal(rtf.slice(rtf.indexOf("\\sectd")).replaceAll("\\impr", "").replaceAll("\\expndtw0", "")
        .replaceAll("\\plain\\kerning0\\fs20 ", "\\plain\\kerning0 ").replaceAll("\\cf0\\fs20 \\par", "\\cf0 \\par"), row.previousSection);
      assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
      assert.deepEqual(input, original);
    }
    assert.deepEqual(outputs[0], outputs[1]);
  } finally {await fs.destroy();}
});

it("scopes mixed imprint, inherited formatting and resets in body, header and footer", async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const cases = [
    ["Before", "", false], ["Direct", '<w:imprint/>', true],
    ["Off", '<w:imprint w:val="false"/>', false], ["Inherited", '<w:rStyle w:val="Child"/>', true],
    ["Reset", '<w:rStyle w:val="Child"/><w:imprint w:val="0"/>', false],
    ["InheritedOff", '<w:rStyle w:val="OffChild"/>', false], ["After", "", false]
  ] as const;
  const paragraph = (story: string) => `<w:p>${cases.map(([text, properties]) => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="36"/>${properties}</w:rPr><w:t>${story}${text}</w:t></w:r>`).join("")}</w:p>`;
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${paragraph("body")}<w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
    "word/header.xml": encode(`<w:hdr ${ns}>${paragraph("header")}</w:hdr>`),
    "word/footer.xml": encode(`<w:ftr ${ns}>${paragraph("footer")}</w:ftr>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="character" w:styleId="Imprintd"><w:rPr><w:imprint/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Imprintd"/></w:style><w:style w:type="character" w:styleId="Off"><w:basedOn w:val="Imprintd"/><w:rPr><w:imprint w:val="off"/></w:rPr></w:style><w:style w:type="character" w:styleId="OffChild"><w:basedOn w:val="Off"/></w:style></w:styles>`)
  });
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const output = decode(files.get("/source.rtf")!);
  for (const story of ["body", "header", "footer"]) for (const [text, , enabled] of cases) {
    const properties = scopedRun(output, story + text);
    assert.equal(properties.includes("impr"), enabled, story + text);
    for (const property of ["f1", "fs36"]) assert.ok(properties.includes(property), property);
  }
});
