import {expect, it, vi} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {createPandocCommand} from "./command.js";

const input = (text: string) => ({bytes: new TextEncoder().encode(text)});
// Recorded with native Pandoc 3.15. Keep literal blank lines and inline controls.
const cases = [
  {name: "loop", x: ["a", "b"], template: "<pre>\n$for(x)$\n$it$\n$endfor$\n</pre>\n", expected: "<pre>\na\nb\n</pre>\n"},
  {name: "true branch", x: true, template: "<pre>\n$if(x)$\nvisible\n$else$\nabsent\n$endif$\n</pre>\n", expected: "<pre>\nvisible\n</pre>\n"},
  {name: "false branch", x: false, template: "<pre>\n$if(x)$\nvisible\n$else$\nabsent\n$endif$\n</pre>\n", expected: "<pre>\nabsent\n</pre>\n"},
  {name: "empty loop", x: [], template: "<pre>\n$for(x)$\n$it$\n$endfor$\n</pre>\n", expected: "<pre>\n</pre>\n"},
  {name: "inline", x: ["a", "b"], template: "<pre>$for(x)$$it$$sep$|$endfor$</pre>\n", expected: "<pre>a|b</pre>\n"},
  {name: "literal blank lines", x: true, template: "<pre>\n\ntext\n\n</pre>\n", expected: "<pre>\n\ntext\n\n</pre>\n"},
  // Multiline block rules also checked with native Pandoc 2.19.2.
  {name: "blank lines inside a block", x: true, template: "<pre>\n$if(x)$\n\ntext\n\n$endif$\n</pre>\n", expected: "<pre>\n\ntext\n\n</pre>\n"},
  {name: "separator", x: ["a", "b"], template: "<pre>\n$for(x)$\n$it$\n$sep$\n,\n$endfor$\n</pre>\n", expected: "<pre>\na\n,\nb\n</pre>\n"},
  {name: "inline opening", x: true, template: "<pre>\n$if(x)$text\n$endif$\n</pre>\n", expected: "<pre>\ntext\n\n</pre>\n"},
  {name: "inline closing", x: true, template: "<pre>\n$if(x)$\ntext$endif$\n</pre>\n", expected: "<pre>\ntext</pre>\n"},
  {name: "spaces after directives", x: true, template: "<pre>\n  $if(x)$  \ntext\n  $endif$  \n</pre>\n", expected: "<pre>\n    \ntext\n    \n</pre>\n"},
  {name: "nested blocks", x: ["a", "b"], template: "<pre>\n$for(x)$\n$if(it)$\n$it$\n$endif$\n$endfor$\n</pre>\n", expected: "<pre>\na\nb\n</pre>\n"},
  {name: "CRLF controls", x: true, template: "<pre>$if(x)$\r\ntext$endif$\r\n</pre>\n", expected: "<pre>text</pre>\n"},
  {name: "CR controls", x: true, template: "<pre>$if(x)$\rtext$endif$\r</pre>\n", expected: "<pre>text</pre>\n"},
  // Preserve the package's body-newline contract and final literal newline.
  {name: "body newline", x: true, template: "$if(x)$\n$body$\n$endif$\n\n", expected: "<p>Body</p>\n\n"}
];

for (const mode of ["memory", "retained", "cli"]) it.each(cases)(`renders standalone $name (${mode})`, async ({x, template, expected}) => {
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

it.each([false, true].flatMap(retained => [7, 8].map(outputBytes => ({retained, outputBytes}))))("bounds standalone loop output before writing (storage=$retained, limit=$outputBytes)", async ({retained, outputBytes}) => {
  let output = "";
  const fs = createMemoryFuseFileSystem(), write = vi.fn(async (bytes: Uint8Array) => {output += new TextDecoder().decode(bytes);}), close = vi.fn(async () => {});
  const options = {from: "markdown", to: "html", template: input("$for(x)$\n$it$\n$endfor$\n"), variables: {x: ["aaa", "bbb"]}};
  const context = {limits: {outputBytes}, output: {write, close, async abort() {}}, ...(retained ? {workingFiles: {fs, directory: "/", cacheBytes: 16384}} : {})};
  const run = retained ? convertToOutput([], options, context) : convert([], options, context);
  if (outputBytes === 7) {
    await expect(run).rejects.toMatchObject({code: "E_LIMIT"});
    expect(write).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  } else {
    await run;
    expect(output).toBe("aaa\nbbb\n");
    expect(close).toHaveBeenCalledOnce();
  }
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
