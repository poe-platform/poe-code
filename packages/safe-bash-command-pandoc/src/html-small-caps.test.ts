import {expect, it} from "vitest";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {openRetainedXmlDocument} from "@poe-code/office-xml/retained-xml-document";
import {convert, convertToOutput} from "./index.js";
import {createPandocCommand} from "./command.js";
import {ExecutionContext} from "./execution.js";
import {RetainedRtfAst} from "./retained-rtf-ast.js";
import {BackedJson} from "./backed-json.js";
import {readRetainedXhtml} from "./retained-xhtml-reader.js";

const str = {t: "Str", c: "Tiny"};
const caps = {t: "SmallCaps", c: [str]};
const cases = [
  {name: "class", span: '<span class="smallcaps">Tiny</span>', inline: caps},
  {name: "CSS", span: '<span style="font-variant:small-caps">Tiny</span>', inline: caps},
  {name: "CSS whitespace and case", span: '<span style=" FONT-VARIANT : SMALL-CAPS ; ">Tiny</span>', inline: caps},
  {name: "mixed classes and attributes", span: '<span id="label" class="before smallcaps after" title="Label" data-key="value">Tiny</span>', inline: {t: "Span", c: [["label", ["before", "after"], [["title", "Label"], ["data-key", "value"]]], [caps]]}},
  {name: "remaining CSS", span: '<span style="direction:rtl;font-variant:small-caps;unicode-bidi:isolate">Tiny</span>', inline: {t: "Span", c: [["", [], [["style", "direction:rtl;unicode-bidi:isolate"]]], [caps]]}},
  {name: "class and CSS", span: '<span class="smallcaps" style="font-variant:small-caps">Tiny</span>', inline: caps},
  {name: "repeated class", span: '<span class="smallcaps smallcaps">Tiny</span>', inline: caps},
  {name: "nested formatting", span: '<span class="smallcaps"><strong>Tiny</strong></span>', inline: {t: "SmallCaps", c: [{t: "Strong", c: [str]}]}},
  {name: "empty", span: '<span class="smallcaps"></span>', inline: {t: "SmallCaps", c: []}},
  {name: "ordinary span", span: '<span class="ordinary">Tiny</span>', inline: {t: "Span", c: [["", ["ordinary"], []], [str]]}},
  {name: "case-sensitive class", span: '<span class="SmallCaps">Tiny</span>', inline: {t: "Span", c: [["", ["SmallCaps"], []], [str]]}},
  {name: "different CSS", span: '<span style="font-variant:normal">Tiny</span>', inline: {t: "Span", c: [["", [], [["style", "font-variant:normal"]]], [str]]}},
  {name: "strong", span: '<strong>Tiny</strong>', inline: {t: "Strong", c: [str]}},
  {name: "strong with class", span: '<strong class="smallcaps">Tiny</strong>', inline: {t: "Span", c: [["", ["smallcaps"], []], [{t: "Strong", c: [str]}]]}},
  {name: "chunked CSS", span: '<span style="font-variant:' + ' '.repeat(9000) + 'small-caps;direction:rtl">Tiny</span>', inline: {t: "Span", c: [["", [], [["style", "direction:rtl"]]], [caps]]}},
  {name: "long unrelated CSS", span: '<span style="custom:' + 'x'.repeat(9000) + ';font-variant:small-caps">Tiny</span>', inline: {t: "Span", c: [["", [], [["style", "custom:" + "x".repeat(9000)]]], [caps]]}}
];

for (const path of ["convert", "convertToOutput", "command", "retained XHTML"]) it.each(cases)(`reads $name through ${path}`, async ({span, inline}) => {
  const bytes = new TextEncoder().encode(`<p>${span}</p>`), fs = createMemoryFuseFileSystem();
  let output = "";
  const stdout = {async write(bytes: Uint8Array) {output += new TextDecoder().decode(bytes);}};
  try {
    if (path === "convert") {
      const result = await convert([{bytes}], {from: "html", to: "json"}, {});
      if (result.kind !== "text") throw new Error("Expected text");
      output = result.text;
    } else if (path === "convertToOutput") {
      await convertToOutput([{bytes}], {from: "html", to: "json"}, {
        workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: {...stdout, async close() {}, async abort() {}}
      });
    } else if (path === "command") {
      let stderr = "";
      const result = await createPandocCommand().execute({
        command: "pandoc", cwd: "/", env: {}, fs, args: ["-f", "html", "-t", "json"],
        stdin: (async function* () {yield bytes;})(), signal: new AbortController().signal,
        stdout, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
      });
      expect(result.exitCode).toBe(0); expect(stderr).toBe("");
    } else {
      const source = new TextEncoder().encode(`<html xmlns="http://www.w3.org/1999/xhtml"><body><p>${span}</p></body></html>`);
      const xml = await openRetainedXmlDocument((async function* () {yield source;})(), {workingStorage: {fs, directory: "/", cacheBytes: 16384}});
      const context = new ExecutionContext("read", {yield: async () => {}});
      const storage = new PagedStorage({fs, cwd: "/", env: {}, signal: new AbortController().signal}, 1);
      const outputStorage = new PagedStorage({fs, cwd: "/", env: {}, signal: new AbortController().signal}, 1);
      try {
        const ast = new RetainedRtfAst(storage, units => context.cooperate(units));
        const result = await readRetainedXhtml(xml, ast, storage, context, "chapter.xhtml");
        const wire = new BackedJson(outputStorage, units => context.cooperate(units));
        await ast.write(result.blocks, wire);
        for await (const bytes of wire.chunks()) await stdout.write(bytes);
        output = JSON.stringify({blocks: JSON.parse(output)});
      } finally {await xml.close(); await storage.close(); await outputStorage.close(); await context.close();}
    }
    expect(JSON.parse(output).blocks).toEqual([{t: "Para", c: [inline]}]);
  } finally {await fs.destroy();}
});

it.each([false, true])("keeps SmallCaps HTML output unchanged (working files: %s)", async retained => {
  const bytes = new TextEncoder().encode('<p><span class="smallcaps">Tiny</span></p>'), fs = createMemoryFuseFileSystem();
  let output = "";
  try {
    if (retained) await convertToOutput([{bytes}], {from: "html", to: "html"}, {
      workingFiles: {fs, directory: "/", cacheBytes: 16384},
      output: {async write(bytes) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}}
    });
    else {
      const result = await convert([{bytes}], {from: "html", to: "html"}, {});
      if (result.kind !== "text") throw new Error("Expected text");
      output = result.text;
    }
    expect(output).toBe('<p><span class="smallcaps">Tiny</span></p>\n');
  } finally {await fs.destroy();}
});
