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
  ['""', "|empty"], ["[]", "|empty"], ["null", "|empty"],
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

// Recorded with Pandoc 3.15: arrays use their elements' truth values, while
// loops still visit false elements. Repeat the first value after changed input.
const arrayCases = [
  ["[false]", "no|no"], ['[""]', "no|no"],
  ["[[false]]", "no|no"], ["[[[]]]", "no|no"],
  ["[]", "no|"], ["false", "no|no"], ['""', "no|no"],
  ["0", "yes|yes"], ["{}", "yes|yes"],
  ["[0]", "yes|yes"], ["[{}]", "yes|yes"],
  ["true", "yes|yes"], ['"text"', "yes|yes"],
  ["[false,true]", "yes|no,yes"], ['[[],["text"]]', "yes|no,yes"],
  ["[false]", "no|no"]
] as const;
const arrayTemplate = input("$if(x)$yes$else$no$endif$|$for(x)$$if(it)$yes$else$no$endif$$sep$,$endfor$");

for (const route of ["resident", "retained", "cli"] as const) {
  it.each(["variables", "yaml"])(`evaluates array conditions and nested loop conditions through ${route} using %s`, async origin => {
    const fs = createMemoryFuseFileSystem();
    const command = createPandocCommand();
    if (route === "cli") await writeFuseFile(fs, "/template.html", arrayTemplate.bytes);
    for (const [json, expected] of arrayCases) {
      const bytes = input((origin === "yaml" ? `---\nx: ${json}\n---\n` : "") + "Body.\n").bytes;
      const before = bytes.slice();
      const options = {from: "markdown", to: "html", template: arrayTemplate,
        ...(origin === "variables" ? {variables: {x: JSON.parse(json)}} : {})};
      let output = "", stderr = "";
      const sink = {async write(bytes: Uint8Array) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}};
      if (route === "resident") {
        const result = await convert([{bytes}], options, {});
        expect(result).toMatchObject({kind: "text", diagnostics: []});
        if (result.kind === "text") output = result.text;
      } else if (route === "retained") {
        const result = await convertToOutput([{bytes}], options, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: sink});
        expect(result.diagnostics).toEqual([]);
      } else {
        const result = await command.execute({command: "pandoc", args: ["-fmarkdown", "-thtml", "--template=/template.html",
          ...(origin === "variables" ? [`--variable-json=x:${json}`] : [])], cwd: "/", env: {}, fs,
          signal: new AbortController().signal, stdin: (async function* () {yield bytes;})(), stdout: sink,
          stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
        });
        expect(result).toEqual({exitCode: 0});
      }
      expect.soft(output, json).toBe(expected);
      expect(stderr).toBe("");
      expect(bytes).toEqual(before);
      expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(route === "cli" ? ["template.html"] : []);
    }
  });
}
