import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parse, serialize, type DefaultTreeAdapterMap} from "parse5";
import {parse as parseCss, generate, type DeclarationList} from "css-tree";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./html-html-page-break-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM imports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, with pinned fonts.
// Archive SHA-256: 56ec2d514694cb632f2b24a168cc4915a686edb8c718c59c23d741ab99a649d6.
// Pages come from rereading HTML with only the resolved paragraph CSS repaired.
// The transient empty reset PDF is excluded; four later source renders agree.
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
function* elements(node: DefaultTreeAdapterMap["node"]): Generator<DefaultTreeAdapterMap["element"]> {
  if ("tagName" in node) yield node;
  if ("childNodes" in node) for (const child of node.childNodes) yield* elements(child);
}
function textOf(node: DefaultTreeAdapterMap["node"]): string {
  return "value" in node ? node.value : "childNodes" in node ? node.childNodes.map(textOf).join("") : "";
}
function removeBreaks(html: string) {
  const document = parse(html);
  for (const node of elements(document)) for (const attr of node.attrs) if (attr.name === "style") {
    const css = parseCss(attr.value, {context: "declarationList"}) as DeclarationList;
    css.children = css.children.filter(declaration => declaration.type !== "Declaration" || declaration.property !== "page-break-before");
    attr.value = generate(css);
  }
  return serialize(document);
}

for (const sample of cases) it(`HTML export retains recorded paragraph page ownership: ${sample.name}`, () => {
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const args = ["--headless", "--convert-to", "html", "--outdir", "/output", "/input.html"];
  const result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const html = decode(files.get("/output/input.html"));
  const paragraphs = [...elements(parse(html))].filter(node => node.tagName === "p");
  assert.deepEqual(paragraphs.map(textOf), ["Before", "Target", "After"]);
  assert.deepEqual(paragraphs.flatMap((node, index) => {
    const css = parseCss(node.attrs.find(attr => attr.name === "style")?.value ?? "", {context: "declarationList"}) as DeclarationList;
    const breaks = css.children.toArray().filter(declaration => declaration.type === "Declaration" && declaration.property === "page-break-before");
    if (!sample.breakBefore.includes(index)) {assert.equal(breaks.length, 0); return [];}
    assert.equal(breaks.length, 1);
    assert.equal(generate(breaks[0]!), "page-break-before:always");
    return [index];
  }), sample.breakBefore);

  // The boundary is the only change: retain text, runs and paragraph spacing.
  const control = new Map([["/input.html", encode(removeBreaks(sample.html))]]);
  assert.equal(runSofficeCliSync(args, control).exitCode, 0);
  assert.equal(removeBreaks(html), removeBreaks(decode(control.get("/output/input.html"))));
  for (const source of [input, files.get("/output/input.html")!]) {
    const reread = new Map([["/input.html", source]]);
    const pdfResult = runSofficeCliSync(["--convert-to", "pdf", "/input.html"], reread);
    assert.equal(pdfResult.exitCode, 0, pdfResult.stderr);
    const pdf = PdfDocument.load(reread.get("/input.pdf")!);
    assert.deepEqual(pdf.extractPages().map(page => page.blocks.flatMap(block => block.lines.map(line => line.text))), sample.pages);
  }
  assert.deepEqual(input, original);
  assert.deepEqual([...files.keys()].sort(), ["/input.html", "/output/input.html"]);
});

const styled = '<p>Before</p><p id="target" style="page-break-before:always;margin-left:12pt">' +
  '<a href="#target"><b>Target</b></a> <i>after</i></p><p>Last</p>';
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
for (const route of ["async", "file", "command"] as const) it(`keeps styled HTML boundaries through ${route}`, async () => {
  const input = encode(styled), files = new Map([["/input.htm", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.htm", input);
    const args = ["--convert-to", "html", "/input.htm"];
    const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    const html = decode(route === "async" ? files.get("/input.html") : await readFuseFile(fs, "/input.html"));
    assert.equal(html.split("page-break-before:always").length, 2);
    assert.ok(html.includes("margin-left:12pt"));
    assert.ok(html.includes('<a name="target"></a>'));
    assert.ok(html.includes('href="#target"'));
    assert.ok(html.includes("<b><u>Target</u></b>"));
    assert.ok(html.includes("<i>after</i>"));
    const control = new Map([["/input.htm", encode(removeBreaks(styled))]]);
    assert.equal(runSofficeCliSync(args, control).exitCode, 0);
    assert.equal(removeBreaks(html), removeBreaks(decode(control.get("/input.html"))));
    assert.deepEqual(await readFuseFile(fs, "/input.htm"), input);
    assert.deepEqual(files.get("/input.htm"), input);
  } finally {await fs.destroy();}
});

for (const failure of ["input limit", "output limit", "cancel"] as const) it(`keeps HTML break output atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel HTML breaks");
  const input = encode(styled), previous = encode("previous HTML"), handles = new Set<unknown>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.htm", input); await writeFuseFile(fs, "/input.html", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "html", "/input.htm"], {
      filesystem, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: input.length - 1} : failure === "output limit" ? {maxOutputBytes: 1} : {},
      stderr: sinks.stderr, stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}
    }), failure === "cancel" ? reason : {name: "RangeError"});
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.htm"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.htm", "input.html"]);
  } finally {await fs.destroy();}
});
