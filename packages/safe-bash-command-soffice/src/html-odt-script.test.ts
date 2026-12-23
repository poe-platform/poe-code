import assert from "node:assert/strict";
import {it} from "node:test";
import {parse, type DefaultTreeAdapterMap} from "parse5";
import {runSofficeCliSync} from "./index.js";
import {htmlOdtScripts} from "./html-odt-script.js";
import cases from "./html-pdf-script-cases.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
function scripts(bytes: Uint8Array) {
  const stack: DefaultTreeAdapterMap["node"][] = [parse(decode(bytes))], positions: string[] = [];
  while (stack.length) {
    const node = stack.pop()!;
    if ("tagName" in node) {
      const style = node.attrs.find(a => a.name === "style")?.value;
      if (node.tagName === "sup" || node.tagName === "sub") {
        assert.ok(style);
        assert.ok(style.includes("-soffice-text-position:"));
        positions.push(style);
      }
    }
    if ("childNodes" in node) stack.push(...node.childNodes.slice().reverse());
  }
  return positions;
}

// Recorded ODT script properties from @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0; packet SHA-256
// f6b3f504770b3f17f573235828f0851d1b1765018959b320cead02e581e441fd.
for (const sample of cases) it(`carries recorded HTML script positioning into the ODT bridge: ${sample.name}`, () => {
  const input = encode(sample.html), files = new Map([["/input.html", input]]);
  const result = runSofficeCliSync(["--convert-to", "html", "--outdir", "/output", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const html = files.get("/output/input.html")!, original = html.slice();
  const bridged = htmlOdtScripts(html, new AbortController().signal);
  assert.deepEqual(scripts(bridged), sample.runs.filter(run => run.rise).map(run => `-soffice-text-position:${run.rise > 0 ? 33 : -8}% 80%`));
  // The shared HTML renderer restores the original size; the ODT property scales it once.
  assert.ok(!decode(bridged).includes("font-size:9.6pt"));
  if (!sample.runs.some(run => run.rise)) assert.strictEqual(bridged, html);
  assert.deepEqual(html, original);
  assert.deepEqual(files.get("/input.html"), input);
});

it("preserves nested properties, links, PRE markup and signed script scopes", () => {
  const html = '<pre> A <sup id="raised" style="color:#123456"><b>B</b><sub>C</sub>D</sup>\t<a href="#target">E</a>\nF </pre>';
  const output = decode(htmlOdtScripts(encode(html), new AbortController().signal));
  assert.ok(output.includes('<sup id="raised" style="color:#123456;-soffice-text-position:33% 80%"><b>B</b><sub style="-soffice-text-position:-8% 80%">C</sub>D</sup>'));
  assert.ok(output.includes('<pre> A '));
  assert.ok(output.includes('\t<a href="#target">E</a>\nF </pre>'));
});

it("honors cancellation before reading the intermediate HTML", () => {
  const controller = new AbortController(), reason = new Error("cancel HTML ODT scripts");
  controller.abort(reason);
  assert.throws(() => htmlOdtScripts(encode('<sup>A</sup>'), controller.signal), error => error === reason);
});
