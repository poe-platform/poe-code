import {expect, it} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {createStandalonePandocCommand} from "./safe-bash.js";
import {resolveConversionArgs} from "./defaults.js";

const encoder = new TextEncoder();
async function run(args: string[], files: Record<string, string>, retained: boolean, limits = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const [path, text] of Object.entries(files)) await writeFuseFile(fs, path, encoder.encode(text));
  let stdout = "", stderr = "";
  const result = await createStandalonePandocCommand({limits, ...(retained ? {workingFiles: {fs, directory: "/"}} : {})}).execute({
    args, fs, stdin: [encoder.encode("# First\n\n## Second\n\n```js\nconst x = 1;\n```\n")], signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(Object.keys(files).map(path => path.slice(1)).sort());
  return {...result, stdout, stderr};
}

it.each([false, true])("loads YAML metadata and preserves JSON metadata (retained=%s)", async retained => {
  for (const [path, content] of [["/meta.yaml", "title: Publication\ndraft: true\nauthor: [Alice, Bob]\n"], ["/meta.json", '{"title":"Publication","draft":true,"author":["Alice","Bob"]}']]) {
    const result = await run(["-t", "json", "--metadata-file", path!], {[path!]: content!}, retained);
    expect(result.stderr).toBe(""); expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout).meta).toMatchObject({draft: {t: "MetaBool", c: true}, author: {t: "MetaList", c: expect.any(Array)}});
    expect(result.stdout).toContain("Publication");
  }
});

it.each([false, true])("applies HTML publishing flags (retained=%s)", async retained => {
  const result = await run(["-s", "--toc", "--toc-depth", "1", "--css", "book.css", "--highlight-style", "tango"], {}, retained);
  expect(result.stderr).toBe(""); expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain('<link rel="stylesheet" href="book.css">');
  expect(result.stdout).toContain('href="#first"');
  expect(result.stdout).not.toContain('href="#second"');
  expect(result.stdout).toContain("#204a87");
  expect(result.stdout).toContain('<span class="kw">const</span>');
});

it("resolves publishing defaults and keeps CLI scalar precedence", async () => {
  const parsed = await resolveConversionArgs(["-d", "publish.yaml", "--toc-depth", "2"], {readFile: async () => encoder.encode("to: html\ntoc: true\ntoc-depth: 1\ncss: [book.css]\nhighlight-style: tango\nfilters: [first.lua, citeproc]\nbibliography: [refs.json]\nresource-path: [images, assets]\n")}, new AbortController().signal);
  expect(parsed.options).toMatchObject({tocDepth: 2, css: ["book.css"], highlightStyle: "tango", filters: [{kind: "lua", path: "first.lua"}, {kind: "citeproc"}], resourcePath: ["images", "assets"], metadataJson: [{bibliography: "refs.json"}]});
});

it("preserves explicit filter kinds and repeated bibliography files in defaults", async () => {
  const parsed = await resolveConversionArgs(["-d", "publish.yaml"], {readFile: async () => encoder.encode("filters:\n  - type: lua\n    path: filter.txt\n  - type: json\n    path: filter.lua\nbibliography: [first.json, second.json]\n")}, new AbortController().signal);
  expect(parsed.options.filters).toEqual([{kind: "lua", path: "filter.txt"}, {kind: "json", path: "filter.lua"}, {kind: "citeproc"}]);
  expect(parsed.options.metadataJson).toEqual([{bibliography: ["first.json", "second.json"]}]);
});

it("converts with YAML metadata and HTML publishing defaults", async () => {
  const result = await run(["-d", "/publish.yaml"], {"/publish.yaml": "standalone: true\ntoc: true\ntoc-depth: 1\ncss: [first.css, second.css]\nhighlight-style: tango\nmetadata-file: /meta.yaml\n", "/meta.yaml": "title: Publication\n"}, true);
  expect(result.stderr).toBe(""); expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("<title>Publication</title>");
  expect(result.stdout).toContain('<link rel="stylesheet" href="second.css">');
  expect(result.stdout).not.toContain('href="#second"');
});

it.each([["--toc-depth=0"], ["--toc-depth=7"], ["--toc-depth=NaN"], ["--highlight-style=unknown"], ["-s", "--css=javascript:alert(1)"]])("rejects invalid publishing settings before output: %j", async (...args) => {
  const result = await run(args, {}, true);
  expect(result.exitCode).not.toBe(0); expect(result.stdout).toBe("");
});

it.each(["title: [", "loop: &loop [*loop]\n", "__proto__: bad\n"])("rejects invalid YAML before output: %s", async yaml => {
  const result = await run(["--metadata-file", "/meta.yaml"], {"/meta.yaml": yaml}, true);
  expect(result.exitCode).not.toBe(0); expect(result.stdout).toBe("");
});

it("enforces YAML alias and input budgets", async () => {
  for (const limits of [{yamlAliases: 0}, {inputBytes: 8}]) {
    const result = await run(["--metadata-file", "/meta.yaml"], {"/meta.yaml": "first: &a [one, two]\nsecond: *a\n"}, true, limits);
    expect(result.exitCode).toBe(7); expect(result.stdout).toBe("");
  }
});
