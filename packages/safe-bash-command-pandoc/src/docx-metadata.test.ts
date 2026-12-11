import {expect, it} from "vitest";
import {SaxesParser} from "saxes";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {convert as convertDocument} from "@poe-code/document-converter-rust";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {toByteSource} from "safe-bash-contracts/io";
import {createPandocCommand} from "./command.js";
import {convert} from "./engine.js";

const encode = (text: string) => new TextEncoder().encode(text);
const title = 'Quarterly <review> & 調査';
const blocks = [{t: "Para", c: [{t: "Str", c: "Body stays."}]}];

function relatedPart(parts: Map<string, Uint8Array>, type: string): string {
  let target: string | undefined;
  const parser = new SaxesParser({xmlns: true});
  parser.on("opentag", tag => {
    if (tag.uri === "http://schemas.openxmlformats.org/package/2006/relationships" && tag.local === "Relationship"
      && tag.attributes.Type?.value === type) {
      expect(tag.attributes.TargetMode?.value).not.toBe("External");
      target = tag.attributes.Target?.value;
    }
  });
  parser.write(new TextDecoder().decode(parts.get("_rels/.rels"))).close();
  expect(target).toBeDefined();
  const name = new URL(target!, "https://package.invalid/").pathname.slice(1);
  expect(parts.has(name), name).toBe(true);
  return new TextDecoder().decode(parts.get(name));
}

function elementText(xml: string, namespace: string, local: string): string | undefined {
  let active = false;
  let text: string | undefined;
  const parser = new SaxesParser({xmlns: true});
  parser.on("opentag", tag => {
    active = tag.uri === namespace && tag.local === local;
    if (active) text ??= "";
  });
  parser.on("text", value => {if (active) text += value;});
  parser.on("closetag", () => {active = false;});
  parser.write(xml).close();
  return text;
}

function expectMetadata(bytes: Uint8Array, creator: string | undefined) {
  const parts = readZipArchiveEntries(bytes);
  const core = relatedPart(parts, "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties");
  expect(elementText(core, "http://purl.org/dc/elements/1.1/", "title")).toBe(title);
  expect(elementText(core, "http://purl.org/dc/elements/1.1/", "creator")).toBe(creator);
  const body = relatedPart(parts, "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument");
  expect(elementText(body, "http://schemas.openxmlformats.org/wordprocessingml/2006/main", "t")).toContain("Body stays.");
}

const authors = [
  {name: "MetaString Unicode and XML characters", author: {t: "MetaString", c: 'Ada <&> "李" 🧑🏽‍💻'}, expected: 'Ada <&> "李" 🧑🏽‍💻'},
  {name: "formatted MetaInlines", author: {t: "MetaInlines", c: [{t: "Strong", c: [{t: "Str", c: "Ada"}]}, {t: "Space"}, {t: "Str", c: "Lovelace"}]}, expected: "Ada Lovelace"},
  {name: "ordered mixed author list", author: {t: "MetaList", c: [{t: "MetaString", c: "Ada Lovelace"}, {t: "MetaInlines", c: [{t: "Str", c: "Grace & 李 🛰️"}]}]}, expected: "Ada Lovelace; Grace & 李 🛰️"},
  {name: "absent author", author: undefined, expected: undefined},
  {name: "empty MetaString", author: {t: "MetaString", c: ""}, expected: ""},
  {name: "empty MetaInlines", author: {t: "MetaInlines", c: []}, expected: ""},
  {name: "empty author list", author: {t: "MetaList", c: []}, expected: ""},
  {name: "empty author list entries", author: {t: "MetaList", c: [{t: "MetaString", c: ""}, {t: "MetaString", c: "Ada"}, {t: "MetaInlines", c: []}]}, expected: "; Ada; "},
];

it.each(authors)("preserves $name through the shared converter and Pandoc SDK", async ({author, expected}) => {
  const metadata = {title: {t: "MetaString", c: title}, ...(author === undefined ? {} : {author})};
  const input = encode(JSON.stringify({"pandoc-api-version": [1, 23, 1, 2], meta: metadata, blocks}));
  const original = input.slice();
  const shared = await convertDocument({mode: "pandoc", format: "docx", document: {metadata, blocks}});
  expectMetadata(shared.bytes, expected);
  const sdk = await convert([{bytes: input}], {from: "json", to: "docx"}, {});
  if (sdk.kind !== "binary") throw Error("Expected DOCX");
  expectMetadata(sdk.bytes, expected);
  expect(input).toEqual(original);
});

it.each([
  {author: "author: Ada Lovelace", expected: "Ada Lovelace"},
  {author: "author:\n  - Ada Lovelace\n  - Grace Hopper", expected: "Ada Lovelace; Grace Hopper"},
])("preserves Markdown authors through the actual CLI: $expected", async ({author, expected}) => {
  const fs = createMemoryFuseFileSystem();
  const source = encode(`---\ntitle: 'Quarterly &lt;review&gt; &amp; 調査'\n${author}\n---\n\nBody stays.\n`);
  await writeFuseFile(fs, "/input.md", source);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createPandocCommand().execute({
    command: "pandoc", args: ["-f", "markdown", "-t", "docx", "/input.md", "-o", "/output.docx"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: {async write(bytes) {stdout.push(bytes);}}, stderr: {async write(bytes) {stderr.push(bytes);}}
  });
  expect(result.exitCode, new TextDecoder().decode(Buffer.concat(stderr))).toBe(0);
  expect(stdout).toEqual([]);
  expect(stderr).toEqual([]);
  expectMetadata(await readFuseFile(fs, "/output.docx"), expected);
  expect(await readFuseFile(fs, "/input.md")).toEqual(source);
});
