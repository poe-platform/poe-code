import {expect, it} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {createPandocCommand} from "./command.js";

// Recorded with Pandoc 3.15; no native reference executable is needed by the tests.
const empty = {t: "Subscript", c: []};
const strikeout = {t: "Strikeout", c: [{t: "Str", c: "alpha"}]};
const cases = [
  {text: "~~alpha~~", suffix: "", defaultInlines: [strikeout], defaultHtml: "<del>alpha</del>"},
  {text: "~~~~alpha~~", suffix: "", defaultInlines: [empty, strikeout], defaultHtml: "<sub></sub><del>alpha</del>"},
  {text: "~~alpha~~~", suffix: "~", defaultInlines: [strikeout], defaultHtml: "<del>alpha</del>~"},
];

for (const mode of ["memory", "retained", "cli"]) {
  for (const from of ["markdown-strikeout", "markdown-strikeout-subscript", "markdown"]) {
    for (const to of ["json", "html", "plain"]) {
      it.each(cases)(`preserves empty subscripts in $text (${mode}, ${from}, ${to})`, async entry => {
        const disabled = from === "markdown-strikeout-subscript", defaults = from === "markdown";
        const inlines = disabled ? [] : defaults ? entry.defaultInlines : [
          empty, {t: "Str", c: "alpha"}, empty,
        ];
        const blocks = [{t: "Para", c: [
          {t: "Str", c: "Before:"}, {t: "Space"}, ...inlines, {t: "Str", c: (disabled ? entry.text : entry.suffix) + "."},
        ]}];
        const html = disabled ? entry.text : defaults ? entry.defaultHtml : `<sub></sub>alpha<sub></sub>${entry.suffix}`;
        const plain = disabled ? entry.text : defaults ? `~~alpha~~${entry.suffix}` : `alpha${entry.suffix}`;
        const expected = to === "html" ? `<p>Before: ${html}.</p>\n` : `Before: ${plain}.\n`;
        const fs = createMemoryFuseFileSystem();
        const bytes = new TextEncoder().encode(`Before: ${entry.text}.\n`);
        const options = {from, to, wrap: "none" as const};
        let output = "";
        const sink = {async write(bytes: Uint8Array) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}};
        try {
          if (mode === "memory") {
            const result = await convert([{bytes}], options, {});
            expect(result.diagnostics).toEqual([]);
            if (result.kind !== "text") throw new Error("Expected text output");
            output = result.text;
          } else if (mode === "retained") {
            await convertToOutput([{bytes}], options, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: sink});
          } else {
            let errors = "";
            expect(await createPandocCommand().execute({command: "pandoc", args: ["-f", from, "-t", to, "--wrap=none"], cwd: "/", env: {}, fs,
              signal: new AbortController().signal, stdin: (async function* () {yield bytes;})(), stdout: sink,
              stderr: {async write(bytes) {errors += new TextDecoder().decode(bytes);}}
            })).toEqual({exitCode: 0});
            expect(errors).toBe("");
          }
          if (to === "json") {
            const document = JSON.parse(output);
            expect(document.blocks).toEqual(blocks);
            expect(document.meta).toEqual({});
          }
          else expect(output).toBe(expected);
          expect(await readFuseDirectory(fs, "/")).toEqual([]);
        } finally {await fs.destroy();}
      });
    }
  }
}
