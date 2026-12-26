import {expect, it, vi} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {convert, convertToOutput, writeDocument} from "./engine.js";
import {ExecutionContext} from "./execution.js";
import {createStandalonePandocCommand} from "./safe-bash.js";
import type {Document} from "./types.js";

const input = (text: string) => ({bytes: new TextEncoder().encode(text)});
const template = "$title$|$for(author)$$it$$sep$,$endfor$|$project.name$|$body$";
const yaml = "title: Memo\nauthor: [Ada, Grace]\nproject: {name: Notes}\n";
const expected = "Memo|Ada,Grace|Notes|<p>Hello</p>\n";

// Title/author outputs recorded with Pandoc 3.15; keep native tools out of tests.
it.each([false, true])("binds frontmatter, CLI metadata and metadata files (storage=%s)", async retained => {
  for (const source of ["frontmatter", "cli", "yaml", "json", "override"]) {
    const fs = createMemoryFuseFileSystem();
    const files = {"/template.html": template, "/meta.yaml": yaml,
      "/meta.json": JSON.stringify({title: "Memo", author: ["Ada", "Grace"], project: {name: "Notes"}})};
    for (const [path, text] of Object.entries(files)) await writeFuseFile(fs, path, input(text).bytes);
    const args = ["-fmarkdown", "-thtml", "--template=/template.html"];
    if (source === "yaml" || source === "json") args.push("--metadata-file=/meta." + source);
    if (source === "cli") args.push("-Mtitle:Memo", '-Mauthor:["Ada","Grace"]', '-Mproject:{"name":"Notes"}');
    if (source === "override") args.push("-Vtitle:Variable");
    let stdout = "", stderr = "";
    const result = await createStandalonePandocCommand(retained ? {workingFiles: {fs, directory: "/", cacheBytes: 16384}} : {}).execute({
      args, fs, stdin: [input((source === "frontmatter" || source === "override" ? "---\n" + yaml + "---\n" : "") + "Hello\n").bytes],
      signal: new AbortController().signal,
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    expect({source, ...result, stdout, stderr}).toEqual({source, exitCode: 0, stdout: source === "override" ? expected.replace("Memo", "Variable") : expected, stderr: ""});
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(Object.keys(files).map(path => path.slice(1)).sort());
  }
});

const document: Document = {resources: [], blocks: [{t: "Para", c: [{t: "Str", c: "Hello"}]}], metadata: {
  title: {t: "MetaInlines", c: [{t: "Emph", c: [{t: "Str", c: "Memo"}]}, {t: "Str", c: "<&"}]},
  author: {t: "MetaList", c: [{t: "MetaString", c: "Ada"}, {t: "MetaInlines", c: [{t: "Strong", c: [{t: "Str", c: "Grace"}]}]}]},
  project: {t: "MetaMap", c: {name: {t: "MetaString", c: "Notes"}, roles: {t: "MetaList", c: [{t: "MetaString", c: "writer"}, {t: "MetaString", c: "editor"}]}}},
  abstract: {t: "MetaBlocks", c: [{t: "Para", c: [{t: "Str", c: "Summary"}]}, {t: "Para", c: [{t: "Str", c: "More"}]}]},
  draft: {t: "MetaBool", c: false}
}};

it.each([false, true])("renders typed SDK metadata and preserves variables/includes (override=%s)", async override => {
  const options = {from: "json", to: "html", metadata: document.metadata, ...(override ? {variables: {title: "Variable", project: {name: "Override", roles: ["reader"]}}} : {}),
    template: input(template + "|$for(project.roles)$$it/uppercase$$sep$,$endfor$|$abstract$|$if(draft)$draft$else$final$endif$|$header-includes$"),
    includeBeforeBody: [input("before")], includeAfterBody: [input("after")], includeInHeader: [input("header")]};
  const source = input(JSON.stringify({"pandoc-api-version": [1, 23, 1, 2], meta: {}, blocks: document.blocks}));
  const expected = (override ? "Variable" : "<em>Memo</em>&lt;&amp;") + "|Ada,<strong>Grace</strong>|" + (override ? "Override" : "Notes") + "|before<p>Hello</p>\nafter|" + (override ? "READER" : "WRITER,EDITOR") + "|<p>Summary</p>\n<p>More</p>|final|header";
  expect(await convert([source], options, {})).toMatchObject({text: expected, diagnostics: []});
  expect(await writeDocument(document, {to: options.to, template: options.template, ...(options.variables ? {variables: options.variables} : {}),
    includeBeforeBody: options.includeBeforeBody, includeAfterBody: options.includeAfterBody, includeInHeader: options.includeInHeader}, {})).toMatchObject({text: expected, diagnostics: []});
  const fs = createMemoryFuseFileSystem(); let output = "";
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

it("renders chunked metadata with writer escaping and preflights output limits", async () => {
  const title = "a".repeat(4095) + "𐐨<&";
  const source = input(JSON.stringify({"pandoc-api-version": [1, 23, 1, 2], meta: {
    title: {t: "MetaInlines", c: [{t: "Str", c: title}]}
  }, blocks: []}));
  const options = {from: "json", to: "html", ascii: true, template: input("$title$")};
  const expected = "a".repeat(4095) + "&#66600;&lt;&amp;";
  for (const retained of [false, true]) for (const outputBytes of [expected.length - 1, expected.length]) {
    const fs = createMemoryFuseFileSystem(); let output = "";
    const write = vi.fn(async (bytes: Uint8Array) => {output += new TextDecoder().decode(bytes);});
    const context = {limits: {outputBytes}, output: {write, async close() {}, async abort() {}},
      ...(retained ? {workingFiles: {fs, directory: "/", cacheBytes: 16384}} : {})};
    const result = retained ? convertToOutput([source], options, context) : convert([source], options, context);
    if (outputBytes < expected.length) {await expect(result).rejects.toMatchObject({code: "E_LIMIT"}); expect(write).not.toHaveBeenCalled();}
    else {await result; expect(output).toBe(expected);}
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  }
});

it.each([false, true])("rejects metadata writer warnings before publishing output (storage=%s)", async retained => {
  const fs = createMemoryFuseFileSystem(), write = vi.fn(async () => {});
  const source = input(JSON.stringify({"pandoc-api-version": [1, 23, 1, 2], meta: {
    title: {t: "MetaInlines", c: [{t: "RawInline", c: ["html", "<em>Memo</em>"]}]}
  }, blocks: []}));
  const options = {from: "json", to: "html", template: input("$title$"), rawContent: "retain" as const, failIfWarnings: true};
  const context = {output: {write, async close() {}, async abort() {}}, ...(retained ? {workingFiles: {fs, directory: "/"}} : {})};
  await expect(retained ? convertToOutput([source], options, context) : convert([source], options, context)).rejects.toMatchObject({code: "E_WARNINGS"});
  expect(write).not.toHaveBeenCalled();
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
