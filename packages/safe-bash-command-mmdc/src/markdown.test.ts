import assert from "node:assert/strict";
import { it } from "node:test";
import { markdownImage } from "./markdown.js";

// Recorded URI destinations: Markdown delimiters and URI punctuation belong to
// the filename; percent decoding must recover that filename exactly once.
for (const [name, destination] of [
  ["plain", "plain"],
  ["report name", "report%20name"],
  ["report#name", "report%23name"],
  ["report%20name", "report%2520name"],
  ["report)name", "report%29name"],
  ["report(name", "report%28name"],
  ["report(name)", "report%28name%29"],
  ["report[name]", "report%5Bname%5D"],
  ["café", "caf%C3%A9"],
  ["report?name", "report%3Fname"]
]) {
  it(`serializes the Markdown image destination for ${name}`, () => {
    assert.equal(markdownImage("/docs/out.md", `/docs/${name}-1.svg`),
      `![diagram](./${destination}-1.svg)`);
  });
}
