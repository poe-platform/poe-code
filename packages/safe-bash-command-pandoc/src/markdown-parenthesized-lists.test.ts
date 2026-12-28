import {expect, it} from "vitest";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {createStandalonePandocCommand} from "./safe-bash.js";

for (const path of ["convert", "retained", "command"]) {
  async function render(text: string, from = "markdown", to = "json") {
    const bytes = new TextEncoder().encode(text);
    if (path === "convert") {
      const result = await convert([{bytes}], {from, to}, {});
      if (result.kind !== "text") throw new Error("Expected text");
      return result.text;
    }
    let output = "";
    const sink = {async write(bytes: Uint8Array) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}};
    if (path === "retained") {
      const fs = createMemoryFuseFileSystem();
      try {
        await convertToOutput([{bytes}], {from, to}, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: sink});
      } finally {await fs.destroy();}
    } else {
      let errors = "";
      const result = await createStandalonePandocCommand().execute({
        args: ["-f", from, "-t", to], stdin: [bytes], signal: new AbortController().signal,
        stdout: sink, stderr: {async write(bytes) {errors += new TextDecoder().decode(bytes);}}
      });
      expect(result.exitCode).toBe(0);
      expect(errors).toBe("");
    }
    return output;
  }
  it.each([
    ["a", "b", "LowerAlpha", "a", 1], ["1", "2", "Decimal", "1", 1],
    ["i", "ii", "LowerRoman", "i", 1], ["A", "B", "UpperAlpha", "A", 1],
    ["h", "i", "LowerAlpha", "a", 8], ["H", "I", "UpperAlpha", "A", 8],
    ["iv", "v", "LowerRoman", "i", 4], ["IV", "V", "UpperRoman", "I", 4]
  ] as const)(`reads (%s) lists through ${path}`, async (first, second, style, type, start) => {
    const text = `(${first}) First\n(${second}) Second\n`;
    expect(JSON.parse(await render(text)).blocks).toEqual([
      {t: "OrderedList", c: [[start, {t: style}, {t: "TwoParens"}], [
        [{t: "Plain", c: [{t: "Str", c: "First"}]}],
        [{t: "Plain", c: [{t: "Str", c: "Second"}]}]
      ]]}
    ]);
    expect(await render(text, "markdown", "html")).toBe(
      `<ol${start === 1 ? "" : ` start="${start}"`} type="${type}">\n<li>First</li>\n<li>Second</li>\n</ol>\n`
    );
    for (const from of ["commonmark", "gfm", "markdown-fancy_lists"]) {
      expect(JSON.parse(await render(text, from)).blocks[0].t).toBe("Para");
    }
  });
  it(`separates delimiters and retains nested lists through ${path}`, async () => {
    const blocks = JSON.parse(await render("(a) First\n    - nested\n(b) Second\nc) Third\nd. Fourth\n")).blocks;
    expect(blocks.map((block: {c: unknown[]}) => block.c[0])).toEqual([
      [1, {t: "LowerAlpha"}, {t: "TwoParens"}], [3, {t: "LowerAlpha"}, {t: "OneParen"}],
      [4, {t: "LowerAlpha"}, {t: "Period"}]
    ]);
    expect(blocks[0].c[1]).toHaveLength(2);
    expect(blocks[0].c[1][0][1].t).toBe("BulletList");
  });
  it(`keeps malformed markers and code literal through ${path}`, async () => {
    for (const marker of ["(a.", "(1.", "(iv.", "()", "((a))", "(a)b", "(iiii)", "(1234567890)", "(K)"]) {
      expect(JSON.parse(await render(`${marker} text\n`)).blocks[0].t).toBe("Para");
    }
    expect(JSON.parse(await render("```\n(a) First\n```\n")).blocks[0]).toEqual(
      {t: "CodeBlock", c: [["", [], []], "(a) First"]}
    );
  });
}
