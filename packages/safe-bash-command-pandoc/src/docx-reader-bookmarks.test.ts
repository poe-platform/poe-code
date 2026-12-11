import {WD_STYLE_TYPE} from "safe-bash-docx-engine";
import {readFileSync} from "node:fs";
import {expect, it} from "vitest";
import {parseFragment, type DefaultTreeAdapterMap} from "parse5";
import {Document} from "safe-bash-docx-engine/pandoc-adapter";
import {convert, readDocument} from "./engine.js";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {toByteSource} from "safe-bash-contracts/io";
import {createPandocCommand} from "./command.js";
import type {Block, Inline} from "./ast-types.js";

// python-docx's MIT-licensed par-hlink-frags.docx, unchanged:
// https://github.com/python-openxml/python-docx/blob/e45454602b53e8e572b179ccf1c91093ec9f4ed7/features/steps/test_files/par-hlink-frags.docx
const bytes = readFileSync(new URL("./fixtures/bookmark-links.docx", import.meta.url));
const attr = ["", [], []] as const;
const str = (c: string): Inline => ({t: "Str", c});
const link = (label: string, target: string): Inline => ({t: "Link", c: [attr, [str(label)], [target, ""]]});
const span = (id: string): Inline => ({t: "Span", c: [[id, [], []], []]});

function htmlContent(html: string) {
  const hrefs: string[] = [], ids: string[] = [];
  let text = "";
  const visit = (node: DefaultTreeAdapterMap["node"]) => {
    if ("tagName" in node) {
      const attrs = Object.fromEntries(node.attrs.map(attr => [attr.name, attr.value]));
      if (attrs.id) ids.push(attrs.id);
      if (node.tagName === "a") hrefs.push(attrs.href ?? "");
    }
    if ("value" in node) text += node.value;
    if ("childNodes" in node) node.childNodes.forEach(visit);
  };
  visit(parseFragment(html));
  for (const href of hrefs.filter(href => href.startsWith("#"))) {
    expect(ids.filter(id => id === href.slice(1)), href).toHaveLength(1);
  }
  return {hrefs, ids, text};
}

it("reads the original internal destination in JSON without changing the model URL convention", async () => {
  const model = await Document(bytes);
  const internal = model.paragraphs[1]!.hyperlinks[0]!;
  expect(internal.url).toBe("");
  expect(internal.fragment).toBe("linkedBookmark");
  const result = await convert([{bytes}], {from: "docx", to: "json"}, {});
  if (result.kind !== "text") throw new Error("Expected JSON");
  const blocks = (JSON.parse(result.text) as {blocks: Block[]}).blocks;
  const inlines = blocks.flatMap(block => block.t === "Para" ? block.c : []);
  expect(inlines.flatMap(inline => inline.t === "Link" ? [inline.c[2][0]] : [])).toEqual([
    "#linkedBookmark", "https://foo.com", "https://foo.com?q=bar",
    "http://foo.com/#intro", "https://foo.com?q=bar#baz", "court-exif.jpg"
  ]);
  expect(inlines.filter(inline => inline.t === "Span")).toEqual([span("linkedBookmark")]);
  expect(blocks[6]?.t === "Para" && blocks[6].c.slice(0, 6)).toEqual([str("Seven"), {t: "Space"}, str("with"), {t: "Space"}, span("linkedBookmark"), str("bookmark")]);
});

it.each(["html", "markdown"])("exports resolvable original bookmark links through %s", async to => {
  const original = bytes.slice();
  const result = await convert([{bytes}], {from: "docx", to}, {});
  if (result.kind !== "text") throw new Error("Expected text");
  expect(bytes).toEqual(original);
  if (to === "markdown") expect(result.text).toContain("[]{#linkedBookmark}");
  const html = to === "html" ? result : await convert([{bytes: new TextEncoder().encode(result.text)}], {from: "markdown", to: "html"}, {});
  if (html.kind !== "text") throw new Error("Expected HTML");
  expect(htmlContent(html.text)).toEqual({
    hrefs: ["#linkedBookmark", "https://foo.com", "https://foo.com?q=bar", "http://foo.com/#intro", "https://foo.com?q=bar#baz", "court-exif.jpg"],
    ids: ["linkedBookmark"],
    text: "One\nTwo with link to bookmark.\nThree with link to https://foo.com.\nFour with link to https://foo.com?q=bar.\nFive with link to http://foo.com#introduction.\nSix with link to https://foo.com?q=bar#the-bar.\nSeven with bookmark referred to by prior link.\nEight with link to file.\nNine.\n"
  });
});

async function documentWithBody(body: string) {
  const model = await Document();
  model.styles.add_style("Heading 1", WD_STYLE_TYPE.PARAGRAPH).style_id = "Heading1";
  model.store.change(model.part.partname.toString(), xml => {
    const container = xml.root.children.find(node => node.localName === "body")!;
    xml.insertChildren(container, body.split("<w:p>").join(`<w:p xmlns:w="${xml.root.namespace}">`), container.children[0]);
  });
  const chunks: Uint8Array[] = [];
  await model.save({async write(bytes) {chunks.push(bytes.slice());}});
  return Buffer.concat(chunks);
}

const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const jump = (name: string, label: string) => `<w:hyperlink w:anchor="${name}">${run(label)}</w:hyperlink>`;
const bookmark = (name: string, id: number) => `<w:bookmarkStart w:id="${id}" w:name="${name}"/><w:bookmarkEnd w:id="${id}"/>`;

it("preserves forward/backward and repeated links, mid-paragraph targets, and hidden bookmark policy", async () => {
  const source = await documentWithBody(
    `<w:p>${bookmark("_GoBack", 0)}${jump("middle", "forward")}</w:p>` +
    `<w:p>${run("before")}${bookmark("middle", 1)}${run("after")}${bookmark("_Hidden", 2)}${run("end")}</w:p>` +
    `<w:p>${jump("middle", "backward")}${jump("middle", "again")}${jump("_Hidden", "hidden")}</w:p>` +
    `<w:p>${bookmark("_Unused", 3)}</w:p>`
  );
  expect((await readDocument({bytes: source}, {from: "docx"}, {})).blocks).toEqual([
    {t: "Para", c: [link("forward", "#middle")]},
    {t: "Para", c: [str("before"), span("middle"), str("after"), span("_Hidden"), str("end")]},
    {t: "Para", c: [link("backward", "#middle"), link("again", "#middle"), link("hidden", "#_Hidden")]}
  ]);
  for (const to of ["html", "markdown"]) {
    const result = await convert([{bytes: source}], {from: "docx", to}, {});
    if (result.kind !== "text") throw new Error("Expected text");
    const html = to === "html" ? result : await convert([{bytes: new TextEncoder().encode(result.text)}], {from: "markdown", to: "html"}, {});
    if (html.kind !== "text") throw new Error("Expected HTML");
    expect(htmlContent(html.text)).toEqual({hrefs: ["#middle", "#middle", "#middle", "#_Hidden"], ids: ["middle", "_Hidden"], text: "forward\nbeforeafterend\nbackwardagainhidden\n"});
  }
});

it("reserves bookmark names before generating heading IDs", async () => {
  const source = await documentWithBody(
    `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${run("middle")}</w:p>` +
    `<w:p>${jump("middle", "forward")}</w:p>` +
    `<w:p>${bookmark("middle", 1)}${run("destination")}</w:p>`
  );
  const document = await readDocument({bytes: source}, {from: "docx"}, {});
  expect(document.blocks).toEqual([
    {t: "Header", c: [1, ["middle-1", [], []], [str("middle")]]},
    {t: "Para", c: [link("forward", "#middle")]},
    {t: "Para", c: [span("middle"), str("destination")]}
  ]);
  const html = await convert([{bytes: source}], {from: "docx", to: "html"}, {});
  if (html.kind !== "text") throw new Error("Expected HTML");
  expect(htmlContent(html.text).ids).toEqual(["middle-1", "middle"]);
});


it("preserves input bytes and atomic command output on limit or cancellation failures", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", bytes);
  const errors: string[] = [];
  const execution = {command: "pandoc", args: ["/input.docx", "-o", "/output.html"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
    stderr: {async write(bytes: Uint8Array) {errors.push(new TextDecoder().decode(bytes));}}};
  expect(await createPandocCommand().execute(execution), errors.join("")).toEqual({exitCode: 0});
  const original = await readFuseFile(fs, "/output.html");
  expect(htmlContent(new TextDecoder().decode(original)).ids).toEqual(["linkedBookmark"]);
  for (const limits of [{work: 1}, {references: 0}, {outputBytes: 1}]) {
    expect((await createPandocCommand({limits}).execute(execution)).exitCode).not.toBe(0);
    expect(await readFuseFile(fs, "/output.html")).toEqual(original);
  }
  const controller = new AbortController();
  controller.abort();
  await expect(createPandocCommand().execute({...execution, signal: controller.signal})).rejects.toMatchObject({name: "AbortError"});
  expect(await readFuseFile(fs, "/output.html")).toEqual(original);
  expect(bytes.equals(await readFuseFile(fs, "/input.docx"))).toBe(true);
});
