import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import {rtfOdtFonts} from "./rtf-odt-fonts.js";
import cases from "./rtf-odt-keep-next-cases.json" with {type: "json"};

// Recorded LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// The tight on case requires both the keep property and uninterrupted paragraph flow.
const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes);
  const root = parseXml(decode(parts.get("content.xml")!), {retainContent: true});
  const nodes = [...elements(root), ...elements(parseXml(decode(parts.get("styles.xml")!)))];
  const styles = new Map(nodes.filter(node => node.name === "style:style").map(node => [attr(node, "style:name"), node]));
  const text = (node: XmlElement): string => node.name === "text:s" ? " ".repeat(Number(attr(node, "text:c") ?? 1)) : node.content.map(child => child.kind === "element" ? text(child) : child.kind === "text" ? child.text : "").join("");
  const paragraphs = [...elements(root)].filter(node => node.name === "text:p" || node.name === "text:h").map(node => {
    const properties: Record<string, string> = {};
    let style = styles.get(attr(node, "text:style-name"));
    const seen = new Set<XmlElement>();
    while (style) {
      assert.ok(!seen.has(style)); seen.add(style);
      for (const a of style.children.find(child => child.name === "style:paragraph-properties")?.attributes ?? []) properties[a.name] ??= a.value;
      style = styles.get(attr(style, "style:parent-style-name"));
    }
    assert.notEqual(properties["fo:break-before"], "page", "keep-next must not become a page break");
    assert.notEqual(properties["fo:keep-together"], "always", "keep-next must not become keep-lines");
    return {text: text(node), keepNext: properties["fo:keep-with-next"] === "always"};
  });
  return {paragraphs, sections: nodes.filter(node => node.name === "text:section"), parts};
}

for (const fixture of cases) it(`retains recorded ODT keep-next through the command: ${fixture.base}`, async () => {
  const input = encode(fixture.input), fs = createMemoryFuseFileSystem();
  assert.equal(createHash("sha256").update(input).digest("hex"), fixture.inputSHA256);
  try {
    await writeFuseFile(fs, "/source.rtf", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "--outdir", "/output", "/source.rtf"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    const actual = inspect(await readFuseFile(fs, "/output/source.odt"));
    assert.deepEqual(actual.paragraphs, fixture.paragraphs.map((text, index) => ({text, keepNext: fixture.keepNext[index]})));
    if (fixture.setting === "on") assert.equal(actual.sections.length, 0, "synthetic sections must not separate kept paragraphs");
    assert.deepEqual(await readFuseFile(fs, "/source.rtf"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["output", "source.rtf"]);
  } finally {await fs.destroy();}
});

for (const api of ["bytes", "file"] as const) it(`keeps the heading with the next paragraph through the ${api} API`, async () => {
  const fixture = cases.find(value => value.base.endsWith("on-tight"))!, input = encode(fixture.input);
  const fs = createMemoryFuseFileSystem(), files = new Map([["/source.rtf", input]]);
  try {
    await writeFuseFile(fs, "/source.rtf", input);
    const args = ["--convert-to", "odt", "/source.rtf"];
    const result = api === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "");
    const output = api === "bytes" ? files.get("/source.odt")! : await readFuseFile(fs, "/source.odt");
    assert.deepEqual(inspect(output).paragraphs, fixture.paragraphs.map((text, index) => ({text, keepNext: fixture.keepNext[index]})));
    assert.deepEqual(files.get("/source.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/source.rtf"), input);
  } finally {await fs.destroy();}
});

it("preserves authored sections while unwrapping generated paragraph property carriers", async () => {
  const output = await rtfOdtFonts(encode('<section id="authored"><p data-rtf-keep-next="true">Heading</p><p data-rtf-alignment="left">Body</p></section>'), new AbortController().signal,
    [{kind: "paragraph", text: "Heading", keepNext: true}, {kind: "paragraph", text: "Body"}]);
  const actual = inspect(output);
  assert.deepEqual(actual.paragraphs, [{text: "Heading", keepNext: true}, {text: "Body", keepNext: false}]);
  assert.equal(actual.sections.length, 1);
  assert.equal(attr(actual.sections[0]!, "text:name"), "authored");
});

for (const failure of ["cancel", "input-limit", "output-limit", "output-open"] as const) it(`retains the source and previous output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel ODT");
  const input = encode(cases.find(value => value.setting === "on")!.input), previous = encode("previous ODT");
  try {
    await writeFuseFile(fs, "/source.rtf", input); await writeFuseFile(fs, "/source.odt", previous);
    const handles = new Set<unknown>();
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "open") return async (...args: Parameters<typeof fs.open>) => {
        if (args[1]?.access === "write" && failure === "output-open") throw reason;
        const handle = await target.open(...args); handles.add(handle); return handle;
      };
      if (key === "release") return async (...args: Parameters<typeof fs.release>) => {handles.delete(args[1]); return target.release(...args);};
      if (key === "read") return async (...args: Parameters<typeof fs.read>) => {
        assert.ok(args[3] <= 65536);
        const result = await target.read(...args);
        if (failure === "cancel") controller.abort(reason);
        return result;
      };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    }});
    await assert.rejects(runSofficeFileCli(["--convert-to", "odt", "/source.rtf"], {filesystem, signal: controller.signal, stdout: {async write() {}}, stderr: {async write() {}},
      limits: failure === "input-limit" ? {maxInputBytes: 100} : failure === "output-limit" ? {maxOutputBytes: 100} : {}}),
    error => failure === "cancel" || failure === "output-open" ? error === reason : error instanceof RangeError);
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/source.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.odt", "source.rtf"]);
  } finally {await fs.destroy();}
});

it("changes only content.xml when enabling keep-next", async () => {
  const outputs = [];
  for (const setting of ["off", "on"]) {
    const fixture = cases.find(value => value.base.endsWith(`${setting}-tight`))!;
    const files = new Map([["/source.rtf", encode(fixture.input)]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.rtf"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const parts = readZipArchiveEntries(files.get("/source.odt")!);
    parts.delete("content.xml"); outputs.push(parts);
  }
  assert.deepEqual(outputs[0], outputs[1]);
});
