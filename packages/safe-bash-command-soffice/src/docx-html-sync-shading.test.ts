import assert from "node:assert/strict";
import { it } from "node:test";
import { createStoredZipArchive, runSofficeCliSync } from "./index.js";
import { parseHtmlBlocks } from "./html.js";

const shade = (color: string) => `<w:shd w:val="clear" w:fill="${color}" w:color="auto"/>`;
const reset = shade("auto");
const run = (text: string, properties: string) => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;

for (const [name, properties, paragraph, defaults, color] of [
  ...["FFFF00", "00FFFF", "FF00FF"].map(color => [color, shade(color), "", "", color]),
  ["plain", "", "", "", ""],
  ["character", '<w:rStyle w:val="Emphasis"/>', "", "", "FFFF00"],
  ["derived", '<w:rStyle w:val="Derived"/>', "", "", "FFFF00"],
  ["paragraph", "", "EmphasisParagraph", "", "FFFF00"],
  ["paragraph reset", reset, "EmphasisParagraph", "", ""],
  ["bold", shade("FFFF00") + "<w:b/>", "", "", "FFFF00"],
  ["cell", shade("FFFF00") + '<w:b/><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="28"/>', "", "", "FFFF00"],
  ["default", "", "", shade("FFFF00"), "FFFF00"],
  ["default reset", reset, "", shade("FFFF00"), ""]
]) it(`preserves synchronous DOCX run shading: ${name}`, () => {
  const paragraphXml = `<w:p><w:pPr><w:pStyle w:val="${paragraph}"/></w:pPr>${run("Before ", reset)}${run("Target&lt;&amp;&gt;", properties!)}${run(" After", reset)}</w:p>`;
  const input = createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${name === "cell" ? `<w:tbl><w:tr><w:tc>${paragraphXml}</w:tc><w:tc><w:p>${run("Neighbor", "")}</w:p></w:tc></w:tr></w:tbl>` : paragraphXml}</w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr>${defaults}</w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="character" w:styleId="Emphasis"><w:rPr>${shade("FFFF00")}</w:rPr></w:style><w:style w:type="character" w:styleId="Derived"><w:basedOn w:val="Emphasis"/></w:style><w:style w:type="paragraph" w:styleId="EmphasisParagraph"><w:rPr>${shade("FFFF00")}</w:rPr></w:style></w:styles>`)
  });
  const original = input.slice();
  const files = new Map([["/input.docx", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "html", "--outdir", "/output", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  assert.deepEqual([...files.keys()], ["/input.docx", "/output/input.html"]);
  const html = new TextDecoder().decode(files.get("/output/input.html"));
  const css = [color ? `background-color:#${color}` : "", name === "cell" ? "font-size:14pt;font-family:&quot;Arial&quot;" : ""].filter(Boolean).join(";");
  const bold = name === "bold" || name === "cell";
  const text = `Before ${css ? `<span style="${css}">` : ""}${bold ? "<b>" : ""}Target&lt;&amp;&gt;${bold ? "</b>" : ""}${css ? "</span>" : ""} After`;
  assert.ok(html.includes(name === "cell" ? `<td>${text}</td><td>Neighbor</td>` : `<p>${text}</p>`), html);
  assert.equal(html.split("background-color:").length - 1, color ? 1 : 0);
});

it("preserves inline HTML backgrounds and transparent resets on synchronous HTML export", () => {
  const input = new TextEncoder().encode('<p>Before <span style="background-color:#00FFFF">Target&lt;&amp;&gt;<span style="background-color:transparent">Reset</span>Tail</span> After</p>');
  const files = new Map([["/input.html", input]]);
  const result = runSofficeCliSync(["--convert-to", "html", "--outdir", "/output", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const html = new TextDecoder().decode(files.get("/output/input.html"));
  const [block] = parseHtmlBlocks(html);
  assert.equal(block?.text, "Before Target<&>ResetTail After");
  assert.deepEqual(block?.styles?.map(style => [block.text!.slice(style.start, style.end), style.highlight]), [
    ["Before ", undefined], ["Target<&>", "00FFFF"], ["Reset", undefined], ["Tail", "00FFFF"], [" After", undefined]
  ]);
});
