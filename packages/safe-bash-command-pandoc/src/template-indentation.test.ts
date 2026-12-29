import {expect, it, vi} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {createPandocCommand} from "./command.js";

const input = (text: string) => ({bytes: new TextEncoder().encode(text)});
// Recorded with native Pandoc 3.15. Space-only prefixes indent continuation lines; blank lines stay empty.
const cases = [
  {name: "two spaces", x: "one\ntwo", template: "<pre>\n  $x$\n</pre>\n", expected: "<pre>\n  one\n  two\n</pre>\n"},
  {name: "four spaces", x: "one\ntwo", template: "<pre>\n    $x$\n</pre>\n", expected: "<pre>\n    one\n    two\n</pre>\n"},
  {name: "Unicode", x: "é\n😀", template: "<pre>\n  $x$\n</pre>\n", expected: "<pre>\n  é\n  😀\n</pre>\n"},
  {name: "blank line", x: "one\n\nlast", template: "<pre>\n  $x$\n</pre>\n", expected: "<pre>\n  one\n\n  last\n</pre>\n"},
  {name: "single line", x: "one", template: "<pre>\n  $x$\n</pre>\n", expected: "<pre>\n  one\n</pre>\n"},
  {name: "no indentation", x: "one\ntwo", template: "<pre>\n$x$\n</pre>\n", expected: "<pre>\none\ntwo\n</pre>\n"},
  {name: "tab prefix", x: "one\ntwo", template: "<pre>\n\t$x$\n</pre>\n", expected: "<pre>\n\tone\ntwo\n</pre>\n"},
  {name: "text prefix", x: "one\ntwo", template: "<pre>\n  label: $x$\n</pre>\n", expected: "<pre>\n  label: one\ntwo\n</pre>\n"},
  // Keep existing trailing-newline and body-newline behavior.
  {name: "trailing newline", x: "one\n", template: "  $x$\n", expected: "  one\n\n"},
  {name: "body newline", x: "unused", template: "  $body$\n", expected: "  <p>Body</p>\n"},
  // Exercise a newline at a retained-text chunk boundary and a split surrogate pair.
  {name: "chunk boundary", x: "a".repeat(4095) + "\n\n😀", template: "  $x$", expected: "  " + "a".repeat(4095) + "\n\n  😀"},
  {name: "split surrogate", x: "a".repeat(4095) + "😀\nlast", template: "  $x$", expected: "  " + "a".repeat(4095) + "😀\n  last"}
];

for (const mode of ["memory", "retained", "cli"]) it.each(cases)(`renders indented $name (${mode})`, async ({x, template, expected}) => {
  const fs = createMemoryFuseFileSystem();
  const options = {from: "markdown", to: "html5", variables: {x}, template: input(template)};
  let output = "";
  if (mode === "memory") expect(await convert([input("Body\n")], options, {})).toMatchObject({text: expected, diagnostics: []});
  else if (mode === "retained") {
    await convertToOutput([input("Body\n")], options, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: {
      async write(bytes) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}
    }});
    expect(output).toBe(expected);
  } else {
    await writeFuseFile(fs, "/template.html", input(template).bytes);
    let stderr = "";
    const result = await createPandocCommand().execute({command: "pandoc", args: ["-fmarkdown", "-thtml5", "--template=/template.html", "--variable-json=x:" + JSON.stringify(x)], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () {yield input("Body\n").bytes;})(),
      stdout: {async write(bytes) {output += new TextDecoder().decode(bytes);}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    expect(result).toEqual({exitCode: 0});
    expect(stderr).toBe("");
    expect(output).toBe(expected);
  }
  expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(mode === "cli" ? ["template.html"] : []);
});

it.each([false, true])("counts added indentation against output limits (storage=%s)", async retained => {
  const fs = createMemoryFuseFileSystem(), write = vi.fn(), close = vi.fn();
  const options = {from: "markdown", to: "html", template: input("  $x$"), variables: {x: "a\nb\nc"}};
  const context = {limits: {outputBytes: 8}, output: {write, close, async abort() {}}, ...(retained ? {workingFiles: {fs, directory: "/", cacheBytes: 16384}} : {})};
  await expect(retained ? convertToOutput([], options, context) : convert([], options, context)).rejects.toMatchObject({code: "E_LIMIT"});
  expect(write).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
