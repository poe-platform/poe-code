import {expect, it} from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import {createPandocCommand} from "./command.js";
import {convert, convertToOutput} from "./index.js";

const str = (c: string) => ({t: "Str", c});
const space = {t: "Space"};

// Author shapes recorded with native Pandoc 3.15.
it.each([
  {authors: ["Ada"]},
  {authors: ["Ada", "Grace"]},
  {authors: ["Ada", "Grace", "Ada"]}
])("preserves HTML authors in source order: $authors", async ({authors}) => {
  const bytes = new TextEncoder().encode(`<html><head>${authors.map(author => `<meta name="author" content="${author}">`).join("")}</head><body><p>Body</p></body></html>`);
  const values = authors.map(author => ({t: "MetaInlines", c: [str(author)]}));
  const meta = {author: values.length === 1 ? values[0] : {t: "MetaList", c: values}};
  const fs = createMemoryFuseFileSystem();
  try {
    const resident = await convert([{bytes}], {from: "html", to: "json"}, {});
    expect(resident.diagnostics).toEqual([]);
    if (!("text" in resident)) throw new Error("Expected JSON output");
    let retained = "", command = "", stderr = "";
    const result = await convertToOutput([{bytes}], {from: "html", to: "json"}, {
      workingFiles: {fs, directory: "/"},
      output: {async write(bytes) {retained += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}}
    });
    expect(result.diagnostics).toEqual([]);
    const execution = await createPandocCommand().execute({
      command: "pandoc", cwd: "/", env: {LC_ALL: "C", TZ: "UTC"}, fs, args: ["-f", "html", "-t", "json"],
      stdin: (async function* () {yield bytes;})(), signal: new AbortController().signal,
      stdout: {async write(bytes) {command += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    expect(execution.exitCode).toBe(0);
    expect(stderr).toBe("");
    for (const output of [resident.text, retained, command]) {
      expect(JSON.parse(output).meta).toEqual(meta);
      expect(JSON.parse(output).blocks).toEqual([{t: "Para", c: [str("Body")]}]);
    }
  } finally {await fs.destroy();}
});

it.each([
  ['<title>Page</title><meta name="author" content="Bob">', {title: {t: "MetaInlines", c: [str("Page")]}, author: {t: "MetaInlines", c: [str("Bob")]}}],
  ['<title>  Page &amp;\n title </title><meta name="author" content=" Bob &amp; Alice ">', {title: {t: "MetaInlines", c: [str("Page"), space, str("&"), space, str("title")]}, author: {t: "MetaInlines", c: [str("Bob"), space, str("&"), space, str("Alice")]}}],
  ['<title>&lt;em&gt;Page&lt;/em&gt;</title><meta name="author" content="&lt;b&gt;Bob&lt;/b&gt;">', {title: {t: "MetaInlines", c: [str("<em>Page</em>")]}, author: {t: "MetaInlines", c: [str("<b>Bob</b>")]}}],
  ['<script>ignored</script><style>ignored</style>', {}]
])("reads HTML head metadata through the public command: %s", async (head, meta) => {
  let output = "", stderr = "";
  const result = await createPandocCommand().execute({
    command: "pandoc", cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), args: ["-f", "html", "-t", "json"],
    stdin: (async function* () {yield new TextEncoder().encode(`<html><head>${head}</head><body><p>Text.</p></body></html>`);})(),
    signal: new AbortController().signal,
    stdout: {async write(bytes) {output += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  expect(result.exitCode).toBe(0);
  expect(stderr).toBe("");
  expect(JSON.parse(output)).toMatchObject({meta, blocks: [{t: "Para", c: [str("Text.")]}]});
  expect(JSON.parse(output).meta).toEqual(meta);
});
