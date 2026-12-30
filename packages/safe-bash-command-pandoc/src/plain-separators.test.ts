import {expect, it} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {createPandocCommand} from "./command.js";
import type {Attr, Inline} from "./ast-types.js";

const attr: Attr = ["", [], []];
const str = (c: string): Inline => ({t: "Str", c});
const space: Inline = {t: "Space"};
const json = (c: unknown[]) => JSON.stringify({"pandoc-api-version": [1, 23, 1, 2], meta: {}, blocks: [{t: "Para", c}]});
const empty: Inline[] = [
  {t: "Emph", c: []}, {t: "SmallCaps", c: []}, {t: "Strong", c: []}, {t: "Strikeout", c: []},
  {t: "Span", c: [attr, []]}, {t: "Link", c: [attr, [], ["url", ""]]}, {t: "Code", c: [attr, ""]}, str("")
];
const cases = empty.flatMap(node => [
  {name: `${node.t} middle`, from: "json", source: json([str("before"), space, node, space, str("after")]), expected: "before after\n"},
  {name: `${node.t} leading`, from: "json", source: json([node, space, str("after")]), expected: "after\n"},
  {name: `${node.t} trailing`, from: "json", source: json([str("before"), space, node]), expected: "before\n"}
]);
cases.push(
  {name: "HTML middle", from: "html", source: "<p>before <em></em> after</p>", expected: "before after\n"},
  {name: "HTML leading", from: "html", source: "<p><em></em> after</p>", expected: "after\n"},
  {name: "HTML trailing", from: "html", source: "<p>before <em></em></p>", expected: "before\n"},
  {name: "Markdown middle", from: "markdown", source: "before []{.smallcaps} after", expected: "before after\n"},
  {name: "Markdown leading", from: "markdown", source: "[]{.smallcaps} after", expected: "after\n"},
  {name: "Markdown trailing", from: "markdown", source: "before []{.smallcaps}", expected: "before\n"},
  {name: "nested separators", from: "json", source: json([str("before"), space, {t: "Emph", c: [space, {t: "Span", c: [attr, [space]]}]}, space, str("after")]), expected: "before after\n"},
  {name: "nested boundary spaces", from: "json", source: json([str("before"), {t: "Emph", c: [space, str("middle"), space]}, str("after")]), expected: "before middle after\n"},
  {name: "hard break", from: "json", source: json([str("before"), {t: "LineBreak"}, str("after")]), expected: "before\nafter\n"},
  {name: "separators around hard break", from: "json", source: json([str("before"), space, {t: "Emph", c: []}, {t: "LineBreak"}, space, str("after")]), expected: "before\nafter\n"},
  {name: "image placeholder", from: "json", source: json([str("before"), space, {t: "Image", c: [attr, [], ["pic", ""]]}, space, str("after")]), expected: "before [] after\n"},
  {name: "quoted placeholder", from: "json", source: json([str("before"), space, {t: "Quoted", c: [{t: "DoubleQuote"}, []]}, space, str("after")]), expected: "before “” after\n"},
  {name: "only separators and empty wrappers", from: "json", source: json([space, {t: "Emph", c: [space]}, space]), expected: "\n"}
);

for (const wrap of ["none", "preserve", "auto"] as const) {
  const controls = wrap === "auto" ? [] : [
    {name: "literal Str spaces", from: "json", source: json([str("  before  after  ")]), expected: "  before  after  \n"},
    {name: "literal Code spaces", from: "json", source: json([{t: "Code", c: [attr, "  before  after  "]}]), expected: "  before  after  \n"}
  ];
  controls.push({name: "soft break", from: "json", source: json([str("before"), {t: "SoftBreak"}, {t: "Emph", c: []}, space, str("after")]), expected: wrap === "preserve" ? "before\nafter\n" : "before after\n"});
  it.each([...cases, ...controls])(`coalesces plain separators with ${wrap}: $name`, async ({from, source, expected}) => {
    const bytes = new TextEncoder().encode(source), options = {from, to: "plain", wrap};
    expect(await convert([{bytes}], options, {})).toMatchObject({text: expected, diagnostics: []});
    const fs = createMemoryFuseFileSystem();
    let output = "", errors = "";
    const stdout = {async write(chunk: Uint8Array) {await Promise.resolve(); output += new TextDecoder().decode(chunk);}};
    try {
      expect(await convertToOutput([{bytes}], options, {
        workingFiles: {fs, directory: "/", cacheBytes: 16384},
        output: {...stdout, async close() {}, async abort() {}}
      })).toMatchObject({diagnostics: []});
      expect(output).toBe(expected);
      const command = createPandocCommand();
      // Reuse the same command after both empty and visible output.
      for (const input of [source, "", source]) {
        output = "";
        expect(await command.execute({
          command: "pandoc", args: ["-f", input ? from : "html", "-t", "plain", `--wrap=${wrap}`], cwd: "/", env: {}, fs,
          stdin: (async function* () {yield new TextEncoder().encode(input);})(), stdout,
          stderr: {async write(chunk) {errors += new TextDecoder().decode(chunk);}}, signal: new AbortController().signal
        })).toEqual({exitCode: 0});
        expect(output).toBe(input ? expected : "\n");
      }
      expect(errors).toBe("");
      expect(new TextDecoder().decode(bytes)).toBe(source);
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
    } finally {await fs.destroy();}
  });
}
