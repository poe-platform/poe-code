import {expect, it} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {createPandocCommand} from "./command.js";

// HTML and plain outputs recorded with native Pandoc 3.15.
const cases = [
  {"name": "tilde-strikeout", "input": "Status: ~~~~alpha~~.\n", "markdownHtml": "<p>Status: <sub></sub><del>alpha</del>.</p>\n", "markdownPlain": "Status: ~~alpha~~.\n", "commonmarkHtml": "<p>Status: ~~~~alpha~~.</p>\n", "commonmarkPlain": "Status: ~~~~alpha~~.\n", "gfmHtml": "<p>Status: ~~~~alpha~~.</p>\n", "gfmPlain": "Status: ~~~~alpha~~.\n"},
  {"name": "short-tilde-close", "input": "~~~~text\nalpha\n~~~\n", "markdownHtml": "<p><sub></sub><del>text alpha</del>~</p>\n", "markdownPlain": "~~text alpha~~~\n", "commonmarkHtml": "<pre class=\"text\"><code>alpha\n~~~\n</code></pre>\n", "commonmarkPlain": "    alpha\n    ~~~\n", "gfmHtml": "<pre class=\"text\"><code>alpha\n~~~\n</code></pre>\n", "gfmPlain": "    alpha\n    ~~~\n"},
  {"name": "backtick-info", "input": "```text\none\n", "markdownHtml": "<p>```text one</p>\n", "markdownPlain": "```text one\n", "commonmarkHtml": "<pre class=\"text\"><code>one\n</code></pre>\n", "commonmarkPlain": "    one\n", "gfmHtml": "<pre class=\"text\"><code>one\n</code></pre>\n", "gfmPlain": "    one\n"},
  {"name": "backtick-noinfo", "input": "```\none\n", "markdownHtml": "<p>``` one</p>\n", "markdownPlain": "``` one\n", "commonmarkHtml": "<pre><code>one\n</code></pre>\n", "commonmarkPlain": "    one\n", "gfmHtml": "<pre><code>one\n</code></pre>\n", "gfmPlain": "    one\n"},
  {"name": "tilde", "input": "~~~text\none\n", "markdownHtml": "<p><sub></sub>~text one</p>\n", "markdownPlain": "~text one\n", "commonmarkHtml": "<pre class=\"text\"><code>one\n</code></pre>\n", "commonmarkPlain": "    one\n", "gfmHtml": "<pre class=\"text\"><code>one\n</code></pre>\n", "gfmPlain": "    one\n"},
  {"name": "unicode", "input": "```text\nCafé 🦊\n", "markdownHtml": "<p>```text Café 🦊</p>\n", "markdownPlain": "```text Café 🦊\n", "commonmarkHtml": "<pre class=\"text\"><code>Café 🦊\n</code></pre>\n", "commonmarkPlain": "    Café 🦊\n", "gfmHtml": "<pre class=\"text\"><code>Café 🦊\n</code></pre>\n", "gfmPlain": "    Café 🦊\n"},
  {"name": "no-final-newline", "input": "```text\none", "markdownHtml": "<p>```text one</p>\n", "markdownPlain": "```text one\n", "commonmarkHtml": "<pre class=\"text\"><code>one\n</code></pre>\n", "commonmarkPlain": "    one\n", "gfmHtml": "<pre class=\"text\"><code>one\n</code></pre>\n", "gfmPlain": "    one\n"},
  {"name": "short-close", "input": "```text\none\n``\n", "markdownHtml": "<p>`<code>text one</code></p>\n", "markdownPlain": "`text one\n", "commonmarkHtml": "<pre class=\"text\"><code>one\n``\n</code></pre>\n", "commonmarkPlain": "    one\n    ``\n", "gfmHtml": "<pre class=\"text\"><code>one\n``\n</code></pre>\n", "gfmPlain": "    one\n    ``\n"},
  {"name": "wrong-marker", "input": "```text\none\n~~~\n", "markdownHtml": "<p>```text one <sub></sub>~</p>\n", "markdownPlain": "```text one ~\n", "commonmarkHtml": "<pre class=\"text\"><code>one\n~~~\n</code></pre>\n", "commonmarkPlain": "    one\n    ~~~\n", "gfmHtml": "<pre class=\"text\"><code>one\n~~~\n</code></pre>\n", "gfmPlain": "    one\n    ~~~\n"},
  {"name": "longer-close", "input": "```text\none\n````\n", "markdownHtml": "<pre class=\"text\"><code>one</code></pre>\n", "markdownPlain": "    one\n", "commonmarkHtml": "<pre class=\"text\"><code>one</code></pre>\n", "commonmarkPlain": "    one\n", "gfmHtml": "<pre class=\"text\"><code>one</code></pre>\n", "gfmPlain": "    one\n"},
  {"name": "valid-close", "input": "```text\none\n```\n", "markdownHtml": "<pre class=\"text\"><code>one</code></pre>\n", "markdownPlain": "    one\n", "commonmarkHtml": "<pre class=\"text\"><code>one</code></pre>\n", "commonmarkPlain": "    one\n", "gfmHtml": "<pre class=\"text\"><code>one</code></pre>\n", "gfmPlain": "    one\n"},
  {"name": "valid-tilde", "input": "~~~text\none\n~~~\n", "markdownHtml": "<pre class=\"text\"><code>one</code></pre>\n", "markdownPlain": "    one\n", "commonmarkHtml": "<pre class=\"text\"><code>one</code></pre>\n", "commonmarkPlain": "    one\n", "gfmHtml": "<pre class=\"text\"><code>one</code></pre>\n", "gfmPlain": "    one\n"},
  {"name": "only-opener", "input": "```text", "markdownHtml": "<p>```text</p>\n", "markdownPlain": "```text\n", "commonmarkHtml": "<pre class=\"text\"><code></code></pre>\n", "commonmarkPlain": "\n", "gfmHtml": "<pre class=\"text\"><code></code></pre>\n", "gfmPlain": "\n"},
  {"name": "two-spaces", "input": "  ```text\none\n", "markdownHtml": "<p>```text one</p>\n", "markdownPlain": "```text one\n", "commonmarkHtml": "<pre class=\"text\"><code>one\n</code></pre>\n", "commonmarkPlain": "    one\n", "gfmHtml": "<pre class=\"text\"><code>one\n</code></pre>\n", "gfmPlain": "    one\n"},
  {"name": "ordinary-markup", "input": "before\n```text\n*emphasis*\n\n# heading\n", "markdownHtml": "<p>before ```text <em>emphasis</em></p>\n<h1 id=\"heading\">heading</h1>\n", "markdownPlain": "before ```text emphasis\n\nheading\n", "commonmarkHtml": "<p>before</p>\n<pre class=\"text\"><code>*emphasis*\n\n# heading\n</code></pre>\n", "commonmarkPlain": "before\n\n    *emphasis*\n\n    # heading\n", "gfmHtml": "<p>before</p>\n<pre class=\"text\"><code>*emphasis*\n\n# heading\n</code></pre>\n", "gfmPlain": "before\n\n    *emphasis*\n\n    # heading\n"},
  {"name": "quote-complete", "input": "> ```text\n> one\n> ```\n", "markdownHtml": "<blockquote>\n<pre class=\"text\"><code>one</code></pre>\n</blockquote>\n", "markdownPlain": "      one\n", "commonmarkHtml": "<blockquote>\n<pre class=\"text\"><code>one</code></pre>\n</blockquote>\n", "commonmarkPlain": "      one\n", "gfmHtml": "<blockquote>\n<pre class=\"text\"><code>one</code></pre>\n</blockquote>\n", "gfmPlain": "      one\n"}
];

for (const mode of ["memory", "retained", "cli"]) {
  for (const from of ["markdown", "commonmark", "gfm"] as const) {
    for (const to of ["html5", "plain"] as const) {
      it.each(cases)(`parses $name (${mode}, ${from}, ${to})`, async entry => {
        const fs = createMemoryFuseFileSystem();
        const bytes = new TextEncoder().encode(entry.input);
        const options = {from, to, wrap: "none" as const};
        const expected = entry[`${from}${to === "html5" ? "Html" : "Plain"}`];
        let output = "";
        const sink = {async write(bytes: Uint8Array) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}};
        try {
          if (mode === "memory") expect(await convert([{bytes}], options, {})).toMatchObject({text: expected, diagnostics: []});
          else if (mode === "retained") {
            await convertToOutput([{bytes}], options, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: sink});
            expect(output).toBe(expected);
          } else {
            let stderr = "";
            const result = await createPandocCommand().execute({command: "pandoc", args: ["-f", from, "-t", to, "--wrap=none"], cwd: "/", env: {}, fs,
              signal: new AbortController().signal, stdin: (async function* () {yield bytes;})(), stdout: sink,
              stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
            });
            expect(result).toEqual({exitCode: 0});
            expect(stderr).toBe("");
            expect(output).toBe(expected);
          }
          expect(await readFuseDirectory(fs, "/")).toEqual([]);
        } finally {await fs.destroy();}
      });
    }
  }
}

for (const mode of ["memory", "retained", "cli"]) it(`does not join fences across file-scope inputs (${mode})`, async () => {
  const fs = createMemoryFuseFileSystem();
  const inputs = ["```text\none\n", "```\n"].map(text => ({bytes: new TextEncoder().encode(text)}));
  const expected = "<p>```text one</p>\n<p>```</p>\n";
  const options = {from: "markdown", to: "html5", fileScope: true, wrap: "none" as const};
  let output = "";
  const sink = {async write(bytes: Uint8Array) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}};
  try {
    if (mode === "memory") expect(await convert(inputs, options, {})).toMatchObject({text: expected});
    else if (mode === "retained") {
      await convertToOutput(inputs, options, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: sink});
      expect(output).toBe(expected);
    } else {
      for (const [index, input] of inputs.entries()) await writeFuseFile(fs, `/${index}.md`, input.bytes);
      let stderr = "";
      expect(await createPandocCommand().execute({command: "pandoc", args: ["-fmarkdown", "-thtml5", "--wrap=none", "--file-scope", "/0.md", "/1.md"], cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(), stdout: sink,
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
      })).toEqual({exitCode: 0});
      expect(stderr).toBe("");
      expect(output).toBe(expected);
    }
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(mode === "cli" ? ["0.md", "1.md"] : []);
  } finally {await fs.destroy();}
});
