import {expect, it} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {createPandocCommand} from "./command.js";

const input = (text: string) => ({bytes: new TextEncoder().encode(text)});
const source = input("Hello");
const template = input("$x$|$if(x)$present$else$empty$endif$");
// Recorded with native Pandoc 3.15; interpolation and presence are separate rules.
const cases = [
  ["0", "0|present"], ["-0", "0|present"],
  ["false", "false|empty"], ["true", "true|present"],
  ['""', "|empty"], ["[]", "|empty"],
  ["-1", "-1|present"], ['"0"', "0|present"]
] as const;

for (const retained of [false, true]) {
  it.each(cases)(`renders JSON variable %s with caller storage=${retained}`, async (json, expected) => {
    const options = {from: "markdown", to: "html", variables: {x: JSON.parse(json)}, template};
    if (!retained) {
      expect(await convert([source], options, {})).toMatchObject({kind: "text", text: expected, diagnostics: []});
      return;
    }
    const fs = createMemoryFuseFileSystem();
    let output = "";
    const result = await convertToOutput([source], options, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: {
      async write(bytes) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}
    }});
    expect(output).toBe(expected);
    expect(result.diagnostics).toEqual([]);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  });
}

it.each(cases)("renders --variable-json=x:%s through the CLI", async (json, expected) => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/template.html", template.bytes);
  let stdout = "", stderr = "";
  const result = await createPandocCommand().execute({command: "pandoc", args: ["-fmarkdown", "-thtml", "--template=/template.html", `--variable-json=x:${json}`], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {yield source.bytes;})(),
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  expect(result).toEqual({exitCode: 0});
  expect(stderr).toBe("");
  expect(stdout).toBe(expected);
  expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["template.html"]);
});
