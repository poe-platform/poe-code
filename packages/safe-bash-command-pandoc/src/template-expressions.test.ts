import {expect, it, vi} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {createPandocCommand} from "./command.js";
import {ExecutionContext} from "./execution.js";

const input = (text: string) => ({bytes: new TextEncoder().encode(text)});
const source = input('{"pandoc-api-version":[1,23,1,2],"meta":{},"blocks":[{"t":"Para","c":[{"t":"Str","c":"Hello"}]}]}');
const variables = {
  author: [{name: "Ada", roles: ["writer", "editor"]}, {name: "Grace", roles: ["reviewer"]}],
  title: "Straße Report", map: {name: "Ada"}, empty: [], names: ["Ada", "Grace"],
  nullable: null, emptyString: "", disabled: false, zero: 0
};
// Recorded with Pandoc 3.14 (pandoc-wasm 1.2.0), matching the 3.8.3 template manual.
const cases = [
  ["$for(names)$$names$$sep$, $endfor$", "Ada, Grace"],
  ["$map.name$|$map$|$missing.name$", "Ada|true|"],
  ["$title/uppercase$|$title/uppercase/lowercase$", "STRASSE REPORT|strasse report"],
  ["$for(author)$$author.name$:$for(author.roles)$$it$$sep$ + $endfor$$sep$; $endfor$", "Ada:writer + editor; Grace:reviewer"],
  ["$author.name$", ""],
  ["$for(names/uppercase)$$names$:$it$$sep$, $endfor$", "ADA:ADA, GRACE:GRACE"],
  ["$for(names)$$names$$sep$[$it$]$endfor$", "Ada[]Grace"],
  ["$for(empty)$empty$sep$, $endfor$|$for(title)$$title$$sep$, $endfor$", "|Straße Report"],
  ["$nullable$|$emptyString$|$if(nullable)$bad$else$none$endif$", "||none"],
  ["$for(missing)$bad$endfor$|$for(emptyString)$<$it$>$endfor$|$for(disabled)$<$it$>$endfor$|$for(zero)$<$it$>$endfor$", "|<>|<false>|<0>"],
  ["$if(map.name)$$map.name$$else$missing$endif$|$if(missing.name)$bad$else$none$endif$", "Ada|none"],
  ["$for(author/uppercase)$$it.name$:$for(it.roles/lowercase)$$it$$sep$, $endfor$$sep$; $endfor$", "ADA:writer, editor; GRACE:reviewer"],
  // Preserve this package's existing body-newline contract in these neighboring cases.
  ["$for(body/uppercase)$$it$|$body$$endfor$", "<P>HELLO</P>\n|<P>HELLO</P>\n"],
  ["$for(names)$$names$$endfor$|$$|$body$", "AdaGrace|$|<p>Hello</p>\n"]
] as const;

it.each(cases)("renders template %s in memory and caller storage", async (template, expected) => {
  const options = {from: "json", to: "html", variables, template: input(template)};
  expect(await convert([source], options, {})).toMatchObject({kind: "text", text: expected, diagnostics: []});
  const fs = createMemoryFuseFileSystem();
  let output = "";
  const acquire = vi.spyOn(ExecutionContext.prototype, "acquire").mockRejectedValue(new Error("Whole input forbidden"));
  try {
    await convertToOutput([source], options, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: {
      async write(bytes) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}
    }});
    expect(output).toBe(expected);
    expect(acquire).not.toHaveBeenCalled();
  } finally {acquire.mockRestore();}
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

// Native Pandoc 3.15 emits no loop item for --variable-json=x:null.
it.each([false, true])("skips null template loops (storage=%s)", async retained => {
  const options = {from: "markdown", to: "html", variables: {x: null}, template: input("$for(x)$item<$it$>$sep$, $endfor$")};
  const fs = createMemoryFuseFileSystem();
  let output = "";
  if (retained) {
    await convertToOutput([input("Hello")], options, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: {
      async write(bytes) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}
    }});
    expect(output).toBe("");
  } else expect(await convert([input("Hello")], options, {})).toMatchObject({kind: "text", text: "", diagnostics: []});
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it("skips null template loops through the CLI", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/template.html", input("$for(x)$item<$it$>$endfor$").bytes);
  let stdout = "", stderr = "";
  const result = await createPandocCommand().execute({command: "pandoc", args: ["-fmarkdown", "-thtml", "--template=/template.html", "--variable-json=x:null"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {yield input("Hello").bytes;})(),
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  expect(result).toEqual({exitCode: 0});
  expect(stdout).toBe("");
  expect(stderr).toBe("");
});

it("streams Unicode case pipes across storage chunks with Pandoc's context-free lowercase", async () => {
  const title = "a".repeat(4095) + "𐐨 Straße ΟΣ";
  const options = {from: "json", to: "html", variables: {title}, template: input("$title/uppercase/lowercase$")};
  const expected = "a".repeat(4095) + "𐐨 strasse οσ";
  expect(await convert([source], options, {})).toMatchObject({text: expected});
  const fs = createMemoryFuseFileSystem(); let output = "";
  await convertToOutput([source], options, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: {
    async write(bytes) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}
  }});
  expect(output).toBe(expected);
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it("renders nested fields, separators, maps and pipes through the CLI", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/template.html", input("$for(author)$$author.name/uppercase$:$author$$sep$, $endfor$|$body$").bytes);
  let stdout = "", stderr = "";
  const result = await createPandocCommand().execute({command: "pandoc", args: ["-fjson", "-thtml", "--template=/template.html", "--variable-json=author:" + JSON.stringify(variables.author)], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {yield source.bytes;})(),
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  expect(result).toEqual({exitCode: 0});
  expect(stderr).toBe("");
  expect(stdout).toBe("ADA:true, GRACE:true|<p>Hello</p>\n");
  expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["template.html"]);
});

it.each([false, true].flatMap(retained => [5, 6].map(outputBytes => ({retained, outputBytes}))))("preflights expanded template output (storage=$retained, limit=$outputBytes)", async ({retained, outputBytes}) => {
  let output = "";
  const fs = createMemoryFuseFileSystem(), write = vi.fn(async (bytes: Uint8Array) => {output += new TextDecoder().decode(bytes);}), close = vi.fn(async () => {});
  const options = {from: "json", to: "html", variables: {names: ["ß", "ß"]}, template: input("$for(names)$$names/uppercase$$sep$, $endfor$")};
  const context = {limits: {outputBytes}, output: {write, close, async abort() {}}, ...(retained ? {workingFiles: {fs, directory: "/", cacheBytes: 16384}} : {})};
  const empty = input('{"pandoc-api-version":[1,23,1,2],"meta":{},"blocks":[]}');
  const run = retained ? convertToOutput([empty], options, context) : convert([empty], options, context);
  if (outputBytes === 5) {
    await expect(run).rejects.toMatchObject({code: "E_LIMIT"});
    expect(write).not.toHaveBeenCalled(); expect(close).not.toHaveBeenCalled();
  } else {await run; expect(output).toBe("SS, SS"); expect(close).toHaveBeenCalledOnce();}
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
