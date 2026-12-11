import {expect, it, vi} from "vitest";
import {Document} from "safe-bash-docx-engine/pandoc-adapter";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {convertToOutput, readDocument, writeDocument} from "./engine.js";
import {createPandocCommand} from "./command.js";

async function smallCapsDocument(properties = "<w:smallCaps/>") {
  const model = await Document();
  model.store.change(model.part.partname.toString(), xml => {
    const body = xml.root.children.find(node => node.localName === "body")!;
    xml.replaceElement(body, `<w:body xmlns:w="${xml.root.namespace}"><w:p>` +
      `<w:r><w:rPr>${properties}<w:sz w:val="40"/></w:rPr><w:t>AbCdEf</w:t></w:r>` +
      '</w:p><w:p><w:r><w:t>After paragraph</w:t></w:r></w:p></w:body>');
  });
  const chunks: Uint8Array[] = [];
  await model.save({async write(bytes) {chunks.push(bytes.slice());}});
  return Buffer.concat(chunks);
}
const text = {t: "Str", c: "AbCdEf"} as const;
const after = {t: "Para", c: [{t: "Str", c: "After"}, {t: "Space"}, {t: "Str", c: "paragraph"}]};

it.each(["", ' w:val="true"', ' w:val="1"', ' w:val="on"'])("retains active small caps (%s) and mixed-case source text", async value => {
  const bytes = await smallCapsDocument(`<w:smallCaps${value}/>`), original = Buffer.from(bytes);
  expect((await readDocument({bytes}, {from: "docx"}, {})).blocks).toEqual([
    {t: "Para", c: [{t: "SmallCaps", c: [text]}]}, after
  ]);
  expect(bytes).toEqual(original);
});

it.each(["", '<w:smallCaps w:val="false"/>', '<w:smallCaps w:val="0"/>', '<w:smallCaps w:val="off"/>', "<w:caps/>"])("leaves absent, disabled, and all-caps controls plain (%s)", async properties => {
  const bytes = await smallCapsDocument(properties);
  expect((await readDocument({bytes}, {from: "docx"}, {})).blocks).toEqual([{t: "Para", c: [text]}, after]);
});

it("preserves combined small caps, bold, and italic formatting", async () => {
  const bytes = await smallCapsDocument("<w:smallCaps/><w:b/><w:i/>");
  expect((await readDocument({bytes}, {from: "docx"}, {})).blocks).toEqual([
    {t: "Para", c: [{t: "Emph", c: [{t: "Strong", c: [{t: "SmallCaps", c: [text]}]}]}]}, after
  ]);
});

it.each(["json", "html"])("retains small caps through the %s command without warnings or source mutation", async to => {
  const bytes = await smallCapsDocument(), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", bytes);
  let stdout = "", stderr = "";
  const result = await createPandocCommand().execute({command: "pandoc", args: ["--fail-if-warnings", "-f", "docx", "-t", to, "/input.docx"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  expect(result.exitCode, stderr).toBe(0);
  expect(stderr).toBe("");
  if (to === "json") expect(JSON.parse(stdout).blocks).toEqual([{t: "Para", c: [{t: "SmallCaps", c: [text]}]}, after]);
  else expect(stdout).toBe('<p><span class="smallcaps">AbCdEf</span></p>\n<p>After paragraph</p>\n');
  expect(await readFuseFile(fs, "/input.docx")).toEqual(Uint8Array.from(bytes));
});

it.each(["work", "retainedBytes", "xmlNodes", "xmlDepth", "outputBytes", "cancel"] as const)("keeps small-cap input intact and output atomic on %s failure", async mode => {
  const bytes = await smallCapsDocument(), original = Buffer.from(bytes);
  const controller = new AbortController(), write = vi.fn(async () => {});
  const yieldTurn = vi.fn(async () => {controller.abort();});
  await expect(convertToOutput([{bytes}], {from: "docx", to: "html"}, {
    limits: mode === "cancel" ? {} : {[mode]: 1}, signal: controller.signal,
    ...(mode === "cancel" ? {yield: yieldTurn} : {}), output: {write, async close() {}, async abort() {}}
  })).rejects.toMatchObject({code: mode === "cancel" ? "E_CANCELLED" : "E_LIMIT"});
  if (mode === "cancel") expect(yieldTurn).toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  expect(bytes).toEqual(original);
});

it.each([["docx", "E_UNSUPPORTED_FEATURE"], ["pdf", "E_CAPABILITY"]])("preserves the explicit %s writer refusal for SmallCaps", async (to, code) => {
  const document = await readDocument({bytes: new TextEncoder().encode(JSON.stringify({
    "pandoc-api-version": [1, 23, 1, 2], meta: {}, blocks: [{t: "Para", c: [{t: "SmallCaps", c: [text]}]}]
  }))}, {from: "json"}, {});
  await expect(writeDocument(document, {to}, {})).rejects.toMatchObject({code, format: to, message: expect.stringContaining("SmallCaps")});
});
