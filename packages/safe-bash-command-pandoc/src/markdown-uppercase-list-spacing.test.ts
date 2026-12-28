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
  // Expected ASTs recorded with Pandoc 3.15. Single uppercase period labels
  // need two spaces; multi-character Roman, lowercase and decimal labels do not.
  it.each([
    ["A", 1, "UpperAlpha"], ["B", 2, "UpperAlpha"], ["I", 1, "UpperRoman"],
    ["V", 22, "UpperAlpha"], ["X", 24, "UpperAlpha"],
    ["II", 2, "UpperRoman"], ["IV", 4, "UpperRoman"], ["IX", 9, "UpperRoman"],
    ["a", 1, "LowerAlpha"], ["i", 1, "LowerRoman"], ["1", 1, "Decimal"]
  ] as const)(`preserves %s marker spacing through ${path}`, async (label, start, style) => {
    for (const delimiter of [".", ")"]) for (const gap of [" ", "  ", "\t"]) for (const prefix of ["", "> "]) {
      const prose = delimiter === "." && gap === " " && ["A", "B", "I", "V", "X"].includes(label);
      const block = prose
        ? {t: "Para", c: [{t: "Str", c: `${label}.`}, {t: "Space"}, {t: "Str", c: "First"}]}
        : {t: "OrderedList", c: [[start, {t: style}, {t: delimiter === "." ? "Period" : "OneParen"}], [
          [{t: "Plain", c: [{t: "Str", c: "First"}]}]
        ]]};
      const text = `${prefix}${label}${delimiter}${gap}First\n`;
      expect(JSON.parse(await render(text)).blocks, JSON.stringify(text)).toEqual(prefix ? [{t: "BlockQuote", c: [block]}] : [block]);
    }
  });
  it.each(["commonmark", "gfm", "markdown-fancy_lists"])(`keeps uppercase markers literal in %s through ${path}`, async from => {
    for (const gap of [" ", "  ", "\t"]) {
      expect(JSON.parse(await render(`A.${gap}First\n`, from)).blocks).toEqual([
        {t: "Para", c: [{t: "Str", c: "A."}, {t: "Space"}, {t: "Str", c: "First"}]}
      ]);
    }
  });
}
