import {expect, it, vi} from "vitest";
import {WD_STYLE_TYPE} from "safe-bash-docx-engine";
import {Document} from "safe-bash-docx-engine/pandoc-adapter";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {createPandocCommand} from "./command.js";

const mappings = [["Symbol", "F0B1", "±"], ["Symbol", "F061", "α"], ["Wingdings", "F0FC", "✔"]] as const;
const symbol = (font: string, char: string) => `<w:sym w:font="${font}" w:char="${char}"/>`;
const run = (content: string) => `<w:r><w:t>Before</w:t>${content}<w:t>After</w:t></w:r>`;
async function documentWithBody(body: string) {
  const model = await Document();
  model.styles.add_style("Source Code", WD_STYLE_TYPE.PARAGRAPH).style_id = "SourceCode";
  model.store.change(model.part.partname.toString(), xml => {
    const container = xml.root.children.find(node => node.localName === "body")!;
    xml.replaceElement(container, `<w:body xmlns:w="${xml.root.namespace}">${body}</w:body>`);
  });
  const chunks: Uint8Array[] = [];
  await model.save({async write(bytes) {chunks.push(bytes.slice());}});
  return Buffer.concat(chunks);
}

it.each(mappings)("preserves %s/%s through JSON and HTML commands", async (font, char, unicode) => {
  const bytes = await documentWithBody(`<w:p>${run(symbol(font, char))}</w:p>`);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", bytes);
  for (const to of ["json", "html"]) {
    let stdout = "", stderr = "";
    const result = await createPandocCommand().execute({command: "pandoc",
      args: ["--fail-if-warnings", "-f", "docx", "-t", to, "/input.docx"],
      cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    if (to === "json") expect(JSON.parse(stdout).blocks).toEqual([{t: "Para", c: [{t: "Str", c: `Before${unicode}After`}]}]);
    else expect(stdout).toBe(`<p>Before${unicode}After</p>\n`);
  }
  expect(await readFuseFile(fs, "/input.docx")).toEqual(Uint8Array.from(bytes));
});

it.each([["Symbol", "00b1", "±"], ["Symbol", "0061", "α"], ["Wingdings", "f0fc", "✔"], ["Wingdings", "00fc", "✔"]])("accepts equivalent hexadecimal spelling %s/%s", async (font, char, text) => {
  const bytes = await documentWithBody(`<w:p>${run(symbol(font, char))}</w:p>`);
  expect(await convert([{bytes}], {from: "docx", to: "html"}, {})).toMatchObject({kind: "text", text: `<p>Before${text}After</p>\n`, diagnostics: []});
});

it.each(["json", "html"])("preserves consecutive symbols, Unicode controls and formatting in streamed %s", async to => {
  const body = (text: string) => `<w:p>${run('<w:t>±α✔</w:t>')}<w:hyperlink w:anchor="target">` +
    `<w:r><w:rPr><w:b/><w:i/></w:rPr><w:t>left</w:t>${text}<w:t>right</w:t></w:r></w:hyperlink></w:p>` +
    `<w:p><w:pPr><w:pStyle w:val="SourceCode"/></w:pPr>${run(text)}</w:p>`;
  const bytes = await documentWithBody(body(mappings.map(([font, char]) => symbol(font, char)).join("")));
  const original = Buffer.from(bytes);
  const control = await documentWithBody(body("<w:t>±α✔</w:t>"));
  const expected = await convert([{bytes: control}], {from: "docx", to, failIfWarnings: true}, {});
  if (expected.kind !== "text") throw new Error("Expected text");
  let output = "";
  const result = await convertToOutput([{bytes}], {from: "docx", to, failIfWarnings: true}, {
    output: {async write(bytes) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}}
  });
  expect(output).toBe(expected.text);
  expect(result.diagnostics).toEqual([]);
  expect(bytes).toEqual(original);
});

it.each([
  'w:font="Unknown" w:char="F0B1"', 'w:font="Symbol" w:char="F000"',
  'w:font="Wingdings" w:char="FFFF"', 'w:font="Symbol" w:char="F1B1"',
  'w:font="Symbol" w:char="F0B1junk"', 'w:font="Symbol"', 'w:char="F0B1"'
])("rejects unsupported symbols without writing output: %s", async attributes => {
  for (const properties of ["", '<w:pPr><w:pStyle w:val="SourceCode"/></w:pPr>']) {
    const bytes = await documentWithBody(`<w:p>${properties}${run(`<w:sym ${attributes}/>`)}</w:p>`);
    const original = Buffer.from(bytes), write = vi.fn(async () => {});
    for (const to of ["json", "html"]) await expect(convertToOutput([{bytes}], {from: "docx", to}, {
      output: {write, async close() {}, async abort() {}}
    })).rejects.toMatchObject({code: "E_UNSUPPORTED_FEATURE", message: expect.stringContaining("symbol")});
    expect(write).not.toHaveBeenCalled();
    expect(bytes).toEqual(original);
  }
});

it.each(["work", "retainedBytes", "xmlNodes", "xmlDepth", "outputBytes", "cancel"] as const)("keeps symbol conversion bounded on %s failure", async mode => {
  const bytes = await documentWithBody(`<w:p>${run(symbol("Wingdings", "F0FC").repeat(300))}</w:p>`);
  const original = Buffer.from(bytes), controller = new AbortController(), write = vi.fn(async () => {});
  const yieldTurn = vi.fn(async () => {controller.abort();});
  await expect(convertToOutput([{bytes}], {from: "docx", to: "html"}, {
    limits: mode === "cancel" ? {} : {[mode]: 1}, signal: controller.signal,
    ...(mode === "cancel" ? {yield: yieldTurn} : {}), output: {write, async close() {}, async abort() {}}
  })).rejects.toMatchObject({code: mode === "cancel" ? "E_CANCELLED" : "E_LIMIT"});
  if (mode === "cancel") expect(yieldTurn).toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  expect(bytes).toEqual(original);
});
