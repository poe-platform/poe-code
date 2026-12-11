import {beforeAll, expect, it} from "vitest";
import {Document} from "safe-bash-docx-engine/pandoc-adapter";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {toByteSource} from "safe-bash-contracts/io";
import {createPandocCommand} from "./command.js";
import type {Inline} from "./ast-types.js";

// Native Pandoc maps both active strike properties to Strikeout; the AST
// preserves the meaning, without distinguishing the number of lines.
const cases: {properties: string; inline: Inline; html: string}[] = [
  {properties: '<w:dstrike w:val="true"/>', inline: {t: "Strikeout", c: [{t: "Str", c: "AbCdEf"}]}, html: "<del>AbCdEf</del>"},
  {properties: "<w:dstrike/>", inline: {t: "Strikeout", c: [{t: "Str", c: "AbCdEf"}]}, html: "<del>AbCdEf</del>"},
  {properties: '<w:strike w:val="true"/>', inline: {t: "Strikeout", c: [{t: "Str", c: "AbCdEf"}]}, html: "<del>AbCdEf</del>"},
  {properties: '<w:dstrike w:val="false"/>', inline: {t: "Str", c: "AbCdEf"}, html: "AbCdEf"},
  {properties: '<w:strike w:val="false"/>', inline: {t: "Str", c: "AbCdEf"}, html: "AbCdEf"},
  {properties: "", inline: {t: "Str", c: "AbCdEf"}, html: "AbCdEf"},
  {properties: '<w:strike/><w:dstrike w:val="false"/>', inline: {t: "Strikeout", c: [{t: "Str", c: "AbCdEf"}]}, html: "<del>AbCdEf</del>"},
  {properties: '<w:b/><w:i/><w:strike w:val="false"/><w:dstrike/><w:u w:val="single"/>',
    inline: {t: "Emph", c: [{t: "Strong", c: [{t: "Strikeout", c: [{t: "Underline", c: [{t: "Str", c: "AbCdEf"}]}]}]}]},
    html: '<em><strong><del><u>AbCdEf</u></del></strong></em>'}
];
let bytes: Uint8Array;
beforeAll(async () => {
  const model = await Document();
  model.store.change(model.part.partname.toString(), xml => {
    const body = xml.root.children.find(node => node.localName === "body")!;
    xml.replaceElement(body, `<w:body xmlns:w="${xml.root.namespace}">${cases.map(({properties}) =>
      `<w:p><w:r><w:rPr>${properties}</w:rPr><w:t>AbCdEf</w:t></w:r></w:p>`).join("")}<w:p><w:r><w:t>After paragraph</w:t></w:r></w:p></w:body>`);
  });
  const chunks: Uint8Array[] = [];
  await model.save({async write(chunk) {chunks.push(chunk.slice());}});
  bytes = new Uint8Array(Buffer.concat(chunks));
});

it.each(["json", "html"])("preserves direct DOCX strikeout and emphasis through the CLI to %s", async to => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", bytes);
  let stdout = "", stderr = "";
  const result = await createPandocCommand().execute({
    command: "pandoc", args: ["-f", "docx", "-t", to, "--fail-if-warnings", "/input.docx"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: {async write(chunk) {stdout += new TextDecoder().decode(chunk);}},
    stderr: {async write(chunk) {stderr += new TextDecoder().decode(chunk);}}
  });
  expect(result.exitCode, stderr).toBe(0);
  expect(stderr).toBe("");
  if (to === "json") expect(JSON.parse(stdout).blocks).toEqual([
    ...cases.map(({inline}) => ({t: "Para", c: [inline]})),
    {t: "Para", c: [{t: "Str", c: "After"}, {t: "Space"}, {t: "Str", c: "paragraph"}]}
  ]);
  else expect(stdout).toBe(cases.map(({html}) => `<p>${html}</p>\n`).join("") + "<p>After paragraph</p>\n");
  expect(await readFuseFile(fs, "/input.docx")).toEqual(bytes);
});
