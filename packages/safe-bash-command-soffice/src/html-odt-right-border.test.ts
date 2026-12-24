import assert from "node:assert/strict";
import {test} from "node:test";
import {parse, type DefaultTreeAdapterMap} from "parse5";
import {runSofficeCliSync} from "./index.js";
import samples from "./fixtures/html-docx-right-border.json" with {type: "json"};

// The recorded Writer inputs are shared with the DOCX case. ODT keeps the
// HTML border's 1.4pt clearance; DOCX's rounded w:space must not enter this bridge.
for (const sample of samples) test(`HTML ODT bridge retains the right edge: ${sample.name}`, () => {
  const input = new TextEncoder().encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  const result = runSofficeCliSync(["--convert-to", "html", "--outdir", "/output", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pending: DefaultTreeAdapterMap["node"][] = [parse(new TextDecoder().decode(files.get("/output/input.html")))];
  const borders: string[][] = [];
  while (pending.length) {
    const node = pending.pop()!;
    if ("tagName" in node && node.tagName === "p") borders.push((node.attrs.find(a => a.name === "style")?.value ?? "")
      .split(";").filter(value => value.startsWith("border-") || value.startsWith("padding-")));
    if ("childNodes" in node) pending.push(...node.childNodes.slice().reverse());
  }
  assert.deepEqual(borders, [[], sample.name === "right-red2" ? ["border-right:2pt solid #cc0000", "padding-right:1.4pt"] : [], []]);
  assert.deepEqual(input, original);
});
