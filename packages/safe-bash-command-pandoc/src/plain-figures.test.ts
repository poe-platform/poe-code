import {expect, it, vi} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {createPandocCommand} from "./command.js";
import type {Attr, Block, Inline} from "./ast-types.js";

const attr: Attr = ["", [], []];
const str = (c: string): Inline => ({t: "Str", c});
const para = (...c: Inline[]): Block => ({t: "Para", c});
const photo: Block = {t: "Plain", c: [{t: "Image", c: [attr, [str("Photo")], ["picture.png", ""]]}]};
const figure = (caption: Block[], attributes = attr, body: Block[] = [photo]): Block => ({t: "Figure", c: [attributes, [null, caption], body]});
const row = (...cells: string[]): unknown[] => [attr, cells.map(text => [attr, {t: "AlignDefault"}, 1, 1, [para(str(text))]])];

// Recorded with native Pandoc 3.11, -f json -t plain --wrap=none.
// The original six figure cases also agree with Pandoc 3.15.
const cases = [
  {name: "implicit image", node: figure([para(str("Caption"))]), expected: "[Caption]\n"},
  {name: "identified image", node: figure([para(str("Caption"))], ["figure-one", [], []]), expected: "[Photo]\n"},
  {name: "identified image without caption", node: figure([], ["figure-one", [], []]), expected: "[Photo]\n"},
  {name: "two caption paragraphs", node: figure([para(str("One")), para(str("Two"))]), expected: "[One\nTwo]\n"},
  {name: "text body", node: figure([para(str("Caption"))], attr, [para(str("Body"))]), expected: "Body\n"},
  {name: "empty caption", node: figure([]), expected: "[]\n"},
  {name: "figure class", node: figure([para(str("Caption"))], ["", ["wide"], []]), expected: "[Photo]\n"},
  {name: "figure key value", node: figure([], ["", [], [["width", "10"]]]), expected: "[Photo]\n"},
  {name: "empty image label in fallback", node: figure([], ["figure-one", [], []], [{t: "Plain", c: [{t: "Image", c: [attr, [], ["picture.png", "Title"]]}]}]), expected: "[]\n"},
  {name: "source image label in fallback", node: figure([], ["figure-one", [], []], [{t: "Plain", c: [{t: "Image", c: [attr, [str("picture.png")], ["picture.png", ""]]}]}]), expected: "[]\n"},
  {name: "formatted caption", node: figure([para({t: "Strong", c: [str("One")]}, {t: "Space"}, {t: "Code", c: [attr, "two"]}), para(str("Three"))]), expected: "[One two\nThree]\n"},
  {name: "empty caption paragraphs", node: figure([para(), para(str("One")), para(), para(str("Two")), para()]), expected: "[\nOne\nTwo\n]\n"},
  {name: "quote and div caption", node: figure([{t: "BlockQuote", c: [para(str("One")), {t: "Div", c: [attr, [para(str("Two")), para(str("Three"))]]}]}]), expected: "[One\nTwo\nThree]\n"},
  {name: "code block caption", node: figure([{t: "CodeBlock", c: [attr, "one\ntwo"]}]), expected: "[one\ntwo]\n"},
  {name: "list caption", node: figure([{t: "BulletList", c: [[para(str("One")), para(str("Two"))], [para(str("Three"))]]}]), expected: "[One\nTwoThree]\n"},
  {name: "ordered list caption", node: {t: "Figure", c: [attr, [null, [{t: "OrderedList", c: [[4, {t: "Decimal"}, {t: "Period"}], [[para(str("One"))], [para(str("Two"))]]]}]], [photo]]}, expected: "[OneTwo]\n"},
  {name: "definition caption", node: figure([{t: "DefinitionList", c: [[[str("Term")], [[para(str("One")), para(str("Two"))], [para(str("Three"))]]]]}]), expected: "[Term: One\nTwoThree]\n"},
  {name: "line block caption", node: figure([{t: "LineBlock", c: [[str("One")], [str("Two")]]}]), expected: "[One\nTwo]\n"},
  {name: "header and rule caption", node: figure([{t: "Header", c: [2, attr, [str("One")]]}, {t: "HorizontalRule"}, para(str("Two"))]), expected: "[One\nTwo]\n"},
  {name: "nested figure caption", node: figure([figure([para(str("Ignored"))], attr, [para(str("Body"))])]), expected: "[Body]\n"},
  {name: "table caption", node: {t: "Figure", c: [attr, [null, [{t: "Table", c: [attr, [null, [para(str("Ignored"))]], [[{t: "AlignDefault"}, {t: "ColWidthDefault"}], [{t: "AlignDefault"}, {t: "ColWidthDefault"}]], [attr, [row("Head", "Head2")]], [[attr, 0, [row("Body head", "H2")], [row("Cell", "Cell2")]]], [attr, [row("Foot", "Foot2")]]]}]], [photo]]}, expected: "[HeadHead2\nBody headH2\nCellCell2\nFootFoot2]\n"},
];

for (const mode of ["memory", "retained", "cli"]) {
  it.each(cases)(`projects plain figure $name (${mode})`, async ({node, expected}) => {
    const fs = createMemoryFuseFileSystem();
    const bytes = new TextEncoder().encode(JSON.stringify({"pandoc-api-version": [1, 23, 1, 2], meta: {}, blocks: [node]}));
    const original = bytes.slice(), options = {from: "json", to: "plain", wrap: "none" as const};
    let output = "", stderr = "";
    const sink = {async write(bytes: Uint8Array) {output += new TextDecoder().decode(bytes);}, close: vi.fn(), abort: vi.fn()};
    try {
      if (mode === "memory") expect(await convert([{bytes}], options, {})).toMatchObject({text: expected, diagnostics: []});
      else if (mode === "retained") {
        expect(await convertToOutput([{chunks: [bytes.subarray(0, 100), bytes.subarray(100)]}], options, {
          workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: sink,
        })).toMatchObject({diagnostics: []});
        expect(output).toBe(expected);
        expect(sink.close).toHaveBeenCalledOnce();
        expect(sink.abort).not.toHaveBeenCalled();
      } else {
        expect(await createPandocCommand().execute({command: "pandoc", args: ["-fjson", "-tplain", "--wrap=none"], cwd: "/", env: {}, fs,
          signal: new AbortController().signal, stdin: (async function* () {yield bytes;})(), stdout: sink,
          stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
        })).toEqual({exitCode: 0});
        expect(stderr).toBe("");
        expect(output).toBe(expected);
      }
      expect(bytes).toEqual(original);
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
    } finally {await fs.destroy();}
  });
}

it.each([
  ['<figure><figcaption>Caption</figcaption><p>Body</p></figure>', "Body\n"],
  ['<figure><img src="photo.png" alt="Photo"><figcaption>Caption</figcaption></figure>', "[Caption]\n"],
  ['<figure><img src="photo.png" alt="Photo" title="Title"><figcaption>A <em>rich</em> caption</figcaption></figure>', "[A rich caption]\n"],
  ['<figure><img src="photo.png" alt="Photo"></figure>', "[]\n"],
  ['<figure><figcaption>Caption</figcaption></figure>', "\n"],
  ['<p>Body</p><p>Caption</p>', "Body\n\nCaption\n"],
  ['<figure id="figure-one"><img src="photo.png" alt="Photo"><figcaption>Caption</figcaption></figure>', "[Photo]\n"],
  ['<figure id="figure-one"><img src="photo.png" alt="Photo"></figure>', "[Photo]\n"],
  ['<figure><img src="photo.png" alt="Photo"><figcaption><p>One</p><p>Two</p></figcaption></figure>', "[One\nTwo]\n"],
])("matches native figure projection for %s", async (html, expected) => {
  const input = {bytes: new TextEncoder().encode(html)};
  const options = {from: "html", to: "plain"};
  expect(await convert([input], options, {})).toMatchObject({text: expected, diagnostics: []});
  const fs = createMemoryFuseFileSystem();
  let text = "";
  try {
    const result = await convertToOutput([input], options, {
      workingFiles: {fs, directory: "/", cacheBytes: 16384},
      output: {async write(bytes) {text += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}}
    });
    expect(text).toBe(expected);
    expect(result.diagnostics).toEqual([]);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally {await fs.destroy();}
});
