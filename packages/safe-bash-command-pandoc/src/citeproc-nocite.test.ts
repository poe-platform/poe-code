import {expect, it, vi} from "vitest";
import {convert} from "./engine.js";
import {createCiteprocFilterCapability} from "./citeproc-filters.js";
import {createStandalonePandocCommand} from "./safe-bash.js";
import {createExecutionContext} from "./execution.js";
import type {Document} from "./types.js";

const encoder = new TextEncoder();
const references = [
  {id: "doe", type: "book", title: "First book", author: [{family: "Doe"}], issued: {"date-parts": [[2020]]}},
  {id: "roe", type: "book", title: "Second book", author: [{family: "Roe"}], issued: {"date-parts": [[2021]]}}
];
const options = {from: "markdown", to: "html", filters: [{kind: "citeproc" as const}]};

// Pandoc's documented nocite contract: selected IDs, or @* for every reference,
// add bibliography entries without inserting citations in the document body.
it.each([
  {nocite: "@doe", titles: ["First book"]},
  {nocite: "@roe, @doe", titles: ["Second book", "First book"]},
  {nocite: "@*", titles: ["First book", "Second book"]}
])("renders YAML nocite=$nocite without body citations", async ({nocite, titles}) => {
  const result = await convert([{bytes: encoder.encode(`---\nnocite: '${nocite}'\n---\n\nHello.\n`)}], options, {
    filters: createCiteprocFilterCapability({references})
  });
  expect(result.kind).toBe("text");
  if (result.kind !== "text") throw new Error("Expected HTML");
  expect(result.text).toContain('<p>Hello.</p>\n<div id="refs"');
  for (const reference of references) expect(result.text.includes(reference.title)).toBe(titles.includes(reference.title));
  expect(result.text).not.toContain('class="citation"');
});

it("renders a bibliography from a Markdown file containing only nocite metadata", async () => {
  const result = await convert([{bytes: encoder.encode("---\nnocite: '@*'\n---\n")}], options, {
    filters: createCiteprocFilterCapability({references})
  });
  if (result.kind !== "text") throw new Error("Expected HTML");
  expect(result.text).toContain("First book");
  expect(result.text).toContain("Second book");
  expect(result.text.startsWith('<div id="refs"')).toBe(true);
});

it("combines body citations and repeated nocite IDs without duplicate bibliography entries", async () => {
  const result = await convert([{bytes: encoder.encode("[@doe]\n")}], {
    ...options, metadataJson: [{nocite: ["@roe", "@doe", "@roe"]}], filters: [{kind: "citeproc"}, {kind: "citeproc"}]
  }, {filters: createCiteprocFilterCapability({references})});
  if (result.kind !== "text") throw new Error("Expected HTML");
  expect(result.text).toContain("(Doe, 2020)");
  expect(result.text.split("First book")).toHaveLength(2);
  expect(result.text.split("Second book")).toHaveLength(2);
  expect(result.text.split('id="refs"')).toHaveLength(2);
});

it("reads a bibliography for CLI nocite without body citations", async () => {
  const readFile = vi.fn(async () => encoder.encode(JSON.stringify(references)));
  let stdout = "", stderr = "";
  const result = await createStandalonePandocCommand({filters: createCiteprocFilterCapability({readFile})}).execute({
    args: ["-f", "markdown", "-t", "html", "--citeproc", "--bibliography=refs.json", "-M", "nocite=@*"],
    stdin: [encoder.encode("Hello.\n")], signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  expect(result).toEqual({exitCode: 0});
  expect(stderr).toBe("");
  expect(stdout).toContain("First book");
  expect(stdout).toContain("Second book");
  expect(readFile).toHaveBeenCalledTimes(1);
});

it("preserves typed nocite metadata and replaces a bibliography placeholder", async () => {
  const document: Document = {blocks: [{t: "Div", c: [["refs", [], []], []]}], resources: [], metadata: {
    nocite: {t: "MetaBlocks", c: [{t: "Para", c: [{t: "Cite", c: [[{
      citationId: "roe", citationPrefix: [], citationSuffix: [], citationMode: "NormalCitation", citationNoteNum: 0, citationHash: 0
    }], [{t: "Str", c: "@roe"}]]}]}]}
  }};
  const result = await createCiteprocFilterCapability({references}).apply(document, {kind: "citeproc"},
    Object.assign(createExecutionContext("convert"), {to: "html"}));
  expect(result.metadata).toBe(document.metadata);
  expect(result.resources).toBe(document.resources);
  expect(result.blocks).toHaveLength(1);
  expect(JSON.stringify(result.blocks)).toContain(JSON.stringify({t: "Str", c: "Second"}));
  expect(JSON.stringify(result.blocks)).not.toContain(JSON.stringify({t: "Str", c: "First"}));
  expect(document.blocks).toEqual([{t: "Div", c: [["refs", [], []], []]}]);
});

it("fails before publication for an unavailable uncited reference", async () => {
  const publish = vi.fn();
  await expect(convert([{bytes: encoder.encode("Hello.")}], {...options, metadataJson: [{nocite: "@missing"}]}, {
    filters: createCiteprocFilterCapability({references}), output: {publish}
  })).rejects.toMatchObject({code: "E_AST", message: "Missing CSL reference: missing"});
  expect(publish).not.toHaveBeenCalled();
});

it("applies citation data limits to a nocite-only bibliography before publication", async () => {
  const publish = vi.fn();
  await expect(convert([{bytes: encoder.encode("Hello.")}], {...options, metadataJson: [{nocite: "@*"}]}, {
    limits: {text: 500}, filters: createCiteprocFilterCapability({references}), output: {publish}
  })).rejects.toMatchObject({code: "E_LIMIT"});
  expect(publish).not.toHaveBeenCalled();
});
