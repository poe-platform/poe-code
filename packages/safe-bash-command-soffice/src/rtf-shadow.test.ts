import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {RetainedRtfText} from "./retained-rtf.js";
import reference from "./fixtures/rtf-shadow.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
type Route = "command" | "file" | "async" | "sync";
async function convert(source: string, target: string, route: Route) {
  const input = encode(source), original = input.slice(), fs = createMemoryFuseFileSystem();
  const files = new Map([["/input.rtf", input]]), args = ["--headless", "--convert-to", target, "/input.rtf"];
  let diagnostic = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    assert.deepEqual(files.get("/input.rtf"), original);
    if (route === "sync" || route === "async") {
      assert.deepEqual([...files.keys()].sort(), [`/input.${target}`, "/input.rtf"].sort());
      return files.get(`/input.${target}`)!;
    }
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), [`input.${target}`, "input.rtf"].sort());
    return await readFuseFile(fs, `/input.${target}`);
  } finally {await fs.destroy();}
}
const descendants = (node: XmlElement): XmlElement[] => [node, ...node.children.flatMap(descendants)];
function editable(bytes: Uint8Array, target: "docx" | "odt") {
  const parts = readZipArchiveEntries(bytes), root = parseXml(decode(parts.get(target === "docx" ? "word/document.xml" : "content.xml")!), {retainContent: true});
  const nodes = descendants(root), styles = new Map<string, boolean>();
  const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
  for (const node of nodes.filter(n => n.name === "style:style")) {
    const value = node.children.flatMap(n => n.attributes).find(a => a.name === "fo:text-shadow")?.value;
    if (value !== undefined) styles.set(attr(node, "style:name")!, value !== "none");
  }
  const result: {text: string; shadow: boolean | null}[] = [];
  const visit = (node: XmlElement, shadow: boolean | null = null) => {
    if (node.name === "w:r") {
      const prop = node.children.find(n => n.name === "w:rPr")?.children.find(n => n.name === "w:shadow");
      shadow = prop ? !["0", "false"].includes(attr(prop, "w:val") ?? "true") : null;
    }
    shadow = styles.get(attr(node, "text:style-name") ?? "") ?? shadow;
    if (node.name === "text:s") result.push({text: " ".repeat(Number(attr(node, "text:c") ?? 1)), shadow});
    for (const part of node.content) {
      if (part.kind === "element") visit(part, shadow);
      else if (part.kind === "text" && (target === "odt" || node.name === "w:t")) result.push({text: part.text, shadow});
    }
  };
  for (const node of nodes.filter(n => n.name === (target === "docx" ? "w:p" : "text:p"))) visit(node);
  return result.flatMap(run => [...run.text].map(text => ({text, shadow: run.shadow})));
}

for (const route of ["command", "sync"] as const)
for (const sample of reference.samples)
for (const target of (route === "sync" ? ["docx", "pdf", "txt"] : ["docx", "odt", "pdf", "txt"]) as ("docx" | "odt" | "pdf" | "txt")[])
it(`retains recorded RTF ${sample.variant} in ${target} (${route})`, async () => {
  const output = await convert(sample.sources[target], target, route);
  const expected = sample.runs.flatMap(run => [...run.text].map(text => ({text, shadow: run.shadow})));
  if (target === "docx" || target === "odt") {
    const actual = editable(output, target);
    // ODT can omit a reset when the surrounding spans already restore defaults.
    assert.deepEqual(actual.map(c => ({...c, shadow: !!c.shadow})), expected.map(c => ({...c, shadow: !!c.shadow})));
    if (target === "docx") assert.deepEqual(actual, expected);
    else for (const [index, character] of expected.entries()) if (character.shadow === false) assert.equal(actual[index]!.shadow, false, "explicit off survives ODT export");
  } else if (target === "txt") {
    assert.equal(decode(output).trim().split("\r\n").join("\n"), sample.paragraphs.join("\n"));
  } else {
    const pdf = PdfDocument.load(output), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(pdf.pageCount, 1);
    const foreground = glyphs.filter(g => g.actualText !== ""), shadows = glyphs.filter(g => g.actualText === "");
    assert.equal(foreground.map(g => g.unicode).join(""), sample.paragraphs.join(""));
    // Paint may omit a blank at a run boundary; every visible glyph keeps its scope.
    assert.equal(shadows.map(g => g.unicode).join("").replaceAll(" ", ""), expected.filter(c => c.shadow).map(c => c.text).join("").replaceAll(" ", ""));
    for (const shadow of shadows) {
      const source = foreground.find(g => g.unicode === shadow.unicode && Math.abs(g.matrix[4] + 0.5 - shadow.matrix[4]) < 0.002 && Math.abs(g.baselineY - 0.5 - shadow.baselineY) < 0.002);
      assert.ok(source, "recorded 12pt shadow paints 0.5pt right/down from its original glyph");
      assert.deepEqual(shadow.color, {r: 192 / 255, g: 192 / 255, b: 192 / 255});
      assert.equal(shadow.fontName, source.fontName);
    }
  }
});
for (const route of ["file", "async"] as const)
for (const target of ["pdf", "docx", "odt"] as const) it(`retains shadows in ${target} through the ${route} wrapper`, async () => {
  const source = reference.samples[2]!.sources[target];
  assert.deepEqual(await convert(source, target, route), await convert(source, target, route === "async" && target !== "odt" ? "sync" : "command"));
});
it("restores shadow and explicit off after group state spills from a one-page cache", async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  try {
    const source = encode(String.raw`{\rtf1 A{\shad B${"{".repeat(260)}\shad0 C${"}".repeat(260)}D{\plain E}F}G}`);
    const position = await storage.append(source), text = new RetainedRtfText(storage, signal), snapshot = await text.retain(position, source.length, true);
    const runs = [];
    for await (const style of text.styles(snapshot, 0)) runs.push(style.shadow);
    assert.deepEqual(runs, [undefined, true, false, true, undefined, true, undefined]);
    let body = "";
    for await (const bytes of text.stream(snapshot)) body += decode(bytes);
    assert.equal(body, "ABCDEFG");
    assert.deepEqual(new Uint8Array(await storage.read(position, source.length)), source);
    controller.abort(new Error("stop shadow retention"));
    await assert.rejects(text.retain(position, source.length, true), {message: "stop shadow retention"});
  } finally {await storage.close(); await fs.destroy();}
});
for (const failure of ["input", "output", "cancel"] as const) it(`preserves source, previous output and cleanup on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), input = encode(reference.samples[1]!.sources.pdf), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel shadow conversion"), command = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.rtf"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["input.pdf", "input.rtf"]);
  } finally {await fs.destroy();}
});
