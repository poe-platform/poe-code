import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const cases = [
  ...[6, 9, 18, 24].map(size => ({name: `direct ${size}`, properties: `<w:sz w:val="${size * 2}"/>`, paragraph: "", defaults: "", size})),
  {name: "character", properties: '<w:rStyle w:val="Derived"/>', paragraph: "", defaults: "", size: 24},
  {name: "default", properties: "", paragraph: "", defaults: "36", size: 18},
  {name: "paragraph", properties: "", paragraph: "Small", defaults: "", size: 9},
  {name: "cell", properties: '<w:sz w:val="36"/>', paragraph: "", defaults: "", size: 18},
  {name: "bold color", properties: '<w:sz w:val="36"/><w:b/><w:color w:val="D02030"/>', paragraph: "", defaults: "", size: 18},
  {name: "plain", properties: "", paragraph: "", defaults: "", size: undefined},
  {name: "default reset", properties: '<w:sz w:val="24"/>', paragraph: "", defaults: "36", size: 12},
  {name: "paragraph reset", properties: '<w:sz w:val="24"/>', paragraph: "Small", defaults: "", size: 12}
];
for (const mode of ["file", "sync"] as const) it(`preserves authored DOCX HTML sizes and resets (${mode})`, async () => {
  for (const test of cases) {
    if (mode === "sync" && test.name === "cell") continue;
    const paragraph = `<w:p><w:pPr><w:pStyle w:val="${test.paragraph}"/></w:pPr>${run("Before ", '<w:sz w:val="24"/>')}${run("Target&lt;&amp;&gt;", test.properties)}${run(" After", '<w:sz w:val="24"/>')}</w:p>`;
    const input = createStoredZipArchive({
      "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body>${test.name === "cell" ? `<w:tbl><w:tr><w:tc>${paragraph}</w:tc></w:tr></w:tbl>` : paragraph}</w:body></w:document>`),
      "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}"><w:docDefaults><w:rPrDefault><w:rPr>${test.defaults ? `<w:sz w:val="${test.defaults}"/>` : ""}</w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="character" w:styleId="Large"><w:rPr><w:sz w:val="48"/></w:rPr></w:style><w:style w:type="character" w:styleId="Derived"><w:basedOn w:val="Large"/></w:style><w:style w:type="paragraph" w:styleId="Small"><w:rPr><w:sz w:val="18"/></w:rPr></w:style></w:styles>`)
    });
    const original = input.slice(), args = ["--headless", "--convert-to", "html", "/input.docx"];
    let output: Uint8Array;
    if (mode === "sync") {
      const files = new Map([["/input.docx", input]]);
      const result = runSofficeCliSync(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(files.get("/input.docx"), original);
      output = files.get("/input.html")!;
    } else {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.docx", input);
      const result = await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.html"]);
      output = await readFuseFile(fs, "/input.html");
    }
    const style = [test.name === "bold color" ? "color:#d02030" : "", test.size ? `font-size:${test.size}pt` : ""].filter(Boolean).join(";");
    const expected = `<p${mode === "file" && test.name !== "cell" ? ' style="margin-bottom:0pt;line-height:100%"' : ""}><span style="font-size:12pt">Before </span>${style ? `<span style="${style}">` : ""}${test.name === "bold color" ? "<b>" : ""}Target&lt;&amp;&gt;${test.name === "bold color" ? "</b>" : ""}${style ? "</span>" : ""}<span style="font-size:12pt"> After</span></p>`;
    assert.ok(new TextDecoder().decode(output).includes(expected), `${test.name}: ${new TextDecoder().decode(output)}`);
  }
});
