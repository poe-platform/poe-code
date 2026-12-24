import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";
import {parseHtmlBlocks} from "./html.js";

// Recorded LibreOffice WASM 2.7.2, pinned fonts, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Relative to the no-break
// control, two consumed breaks restore Text Body's 283-twip lower margin.
// Three/four retain one/two hard breaks as well. Explicit lower margins
// remain 0/6/30pt both with and without the consumed breaks.
const cases = [
  {name: "plain", html: "Alpha", text: "Alpha", gap: 0},
  {name: "one", html: "Alpha<br>", text: "Alpha", gap: 0},
  {name: "two", html: "Alpha<br><br>", text: "Alpha", gap: 14.15},
  {name: "three", html: "Alpha<br><br><br>", text: "Alpha\n", gap: 14.15},
  {name: "four", html: "Alpha<br><br><br><br>", text: "Alpha\n\n", gap: 14.15},
  {name: "only two", html: "<br><br>", text: "", gap: 14.15},
  {name: "only three", html: "<br><br><br>", text: "\n", gap: 14.15},
  {name: "leading", html: "<br><br>Alpha", text: "\n\nAlpha", gap: 0},
  {name: "internal", html: "Alpha<br><br>Tail", text: "Alpha\n\nTail", gap: 0},
  {name: "inline scope", html: "<span>Alpha<br></span><br> \n\t <span></span>", text: "Alpha", gap: 14.15},
  ...[0, 6, 30].flatMap(gap => [0, 2].map(breaks => ({name: `${gap}pt with ${breaks} breaks`,
    html: "Alpha" + "<br>".repeat(breaks), text: "Alpha", gap, style: `margin-bottom:${gap}pt`})))
];

for (const tag of ["ol", "ul"]) for (const sample of cases) test(`HTML list paragraph gap: ${tag} ${sample.name}`, async () => {
  const html = `<p>Before</p><${tag}><li style="${"style" in sample ? sample.style : ""}">${sample.html}</li>` +
    `<li>Beta</li><li>Gamma</li></${tag}><p>After</p>`;
  const input = new TextEncoder().encode(html), fs = createMemoryFuseFileSystem();
  const control = html.replace(`<li style="${"style" in sample ? sample.style : ""}">`, '<li style="margin-bottom:0pt">');
  let controlAdvance = 0;
  const labels = tag === "ol" ? ["1. ", "2. ", "3. "] : ["• ", "• ", "• "];
  try {
    await writeFuseFile(fs, "/input.html", input);
    await writeFuseFile(fs, "/control.html", new TextEncoder().encode(control));
    // Match the retained content in the zero-margin control: bullet-only line
    // font metrics are independent of the paragraph gap asserted here.
    for (const [source, target] of [["control", "pdf"], ["input", "pdf"], ["input", "txt"]] as const) {
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", target, "--outdir", "/output", `/${source}.html`]),
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0);
      const output = await readFuseFile(fs, `/output/${source}.${target}`);
      if (target === "txt") assert.equal(new TextDecoder().decode(output),
        ["Before", "    " + labels[0] + sample.text, "    " + labels[1] + "Beta", "    " + labels[2] + "Gamma", "After", ""].join("\n"));
      else {
        const pdf = PdfDocument.load(output), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
        const text = glyphs.map(glyph => glyph.unicode).join("");
        const before = glyphs[0]!, beta = glyphs[text.indexOf("Beta")]!, gamma = glyphs[text.indexOf("Gamma")]!, after = glyphs[text.indexOf("After")]!;
        assert.equal(pdf.pageCount, 1);
        const advance = before.baselineY - beta.baselineY;
        if (source === "control") controlAdvance = advance;
        else assert.ok(Math.abs(advance - controlAdvance - sample.gap) < 0.01, `Beta has the recorded ${sample.gap}pt lower gap`);
        assert.ok(Math.abs(beta.baselineY - gamma.baselineY - 15.85) < 0.01, "the next item has no extra gap");
        assert.ok(Math.abs(gamma.baselineY - after.baselineY - 30) < 0.01, "the outer list gap is unchanged");
      }
    }
    assert.equal(parseHtmlBlocks(html)[1]!.spaceAfter, sample.gap);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  } finally {await fs.destroy();}
});

test("two terminal breaks keep lower spacing local to nested and sibling paragraphs", () => {
  const blocks = parseHtmlBlocks('<ol><li>Alpha<br><br><ul><li>Child<br><br><br></li><li>Next</li></ul>' +
    'Tail<br><br></li><li>Beta</li><li style="margin-bottom:0pt">Last<br><br></li></ol>' +
    '<ul><li>Sibling</li></ul><p>Plain<br><br></p><p style="margin-bottom:6pt">Explicit<br><br></p>');
  assert.deepEqual(blocks.map(block => block.text), ["1. Alpha", "• Child\n", "• Next", "Tail", "2. Beta", "3. Last", "• Sibling", "Plain", "Explicit"]);
  assert.deepEqual(blocks.map(block => block.spaceAfter), [14.15, 14.15, 0, 14.15, 0, 0, 14.15, 14.15, 6]);
});
