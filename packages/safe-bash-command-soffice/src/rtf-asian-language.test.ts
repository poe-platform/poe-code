import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-asian-language.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
type Languages = {val: string; eastAsia: string; bidi: string};
// Recorded reference defaults. Explicit zh-CN is a passing semantic control.
const defaults: Languages = {val: "en-US", eastAsia: "zh-CN", bidi: "hi-IN"};
function inspect(output: Uint8Array, format: string) {
  const parts = readZipArchiveEntries(output);
  const xml = (name: string) => parseXml(decode(parts.get(name)), {retainContent: true});
  const tokens = (text: string, languages: Languages) => [...text].map(text => ({text, ...languages}));
  if (format === "docx") {
    const base = {...defaults};
    if (parts.has("word/styles.xml")) for (const node of elements(xml("word/styles.xml"))) {
      if (node.name === "w:docDefaults") for (const lang of elements(node)) if (lang.name === "w:lang")
        for (const key of ["val", "eastAsia", "bidi"] as const) base[key] = attr(lang, `w:${key}`) ?? base[key];
    }
    return [...elements(xml("word/document.xml"))].filter(n => n.name === "w:r").flatMap(run => {
      const languages = {...base}, lang = run.children.find(n => n.name === "w:rPr")?.children.find(n => n.name === "w:lang");
      if (lang) for (const key of ["val", "eastAsia", "bidi"] as const) languages[key] = attr(lang, `w:${key}`) ?? languages[key];
      return tokens([...elements(run)].filter(n => n.name === "w:t").map(n => n.text).join(""), languages);
    });
  }
  const root = xml("content.xml"), nodes = [...elements(root), ...(parts.has("styles.xml") ? elements(xml("styles.xml")) : [])];
  const styles = new Map(nodes.filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
  function properties(style: XmlElement | undefined, inherited: Languages): Languages {
    if (!style) return inherited;
    const parent = styles.get(attr(style, "style:parent-style-name"));
    const languages = {...(parent ? properties(parent, inherited) : inherited)};
    const props = style.children.find(n => n.name === "style:text-properties");
    if (props) for (const [key, prefix, suffix] of [["val", "fo:", ""], ["eastAsia", "style:", "-asian"], ["bidi", "style:", "-complex"]] as const) {
      const [language, country] = languages[key].split("-");
      languages[key] = `${attr(props, `${prefix}language${suffix}`) ?? language}-${attr(props, `${prefix}country${suffix}`) ?? country}`;
    }
    return languages;
  }
  const base = properties(nodes.find(n => n.name === "style:default-style" && attr(n, "style:family") === "paragraph"), defaults);
  function read(node: XmlElement, inherited: Languages): ReturnType<typeof tokens> {
    const languages = properties(styles.get(attr(node, "text:style-name")), inherited);
    if (node.name === "text:s") return tokens(" ".repeat(Number(attr(node, "text:c") ?? 1)), languages);
    return node.content.flatMap(c => c.kind === "element" ? read(c, languages) : c.kind === "text" ? tokens(c.text, languages) : []);
  }
  return [...elements(root)].filter(n => n.name === "text:p").flatMap(n => read(n, base));
}
function check(output: Uint8Array, sample: typeof recorded.cases[number]) {
  assert.deepEqual(inspect(output, sample.format), sample.runs.flatMap(run => [...run.text].map(text => ({text, ...run.languages}))));
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};

// One matrix per independent writer; aliases use only the scoped reset case below.
for (const sample of recorded.cases) for (const route of sample.format === "docx" ? ["file", "sync"] as const : ["file"] as const)
it(`retains recorded East Asian RTF language: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), original = input.slice(), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--convert-to", sample.format, "/input.rtf"];
  assert.equal(hash(input), sample.inputSHA256);
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "file conversion");
    check(route === "sync" ? files.get(`/input.${sample.format}`)! : await readFuseFile(fs, `/input.${sample.format}`), sample);
    assert.deepEqual(input, original);
    assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
  } finally {await fs.destroy();}
});

for (const format of ["docx", "odt"]) for (const route of ["command", "async"])
it(`exposes East Asian scope restoration through ${format} ${route}`, async () => {
  const sample = recorded.cases.find(c => c.name === `${format}-asian-plain`)!, input = encode(sample.rtf), fs = createMemoryFuseFileSystem();
  const files = new Map([["/input.rtf", input]]), args = ["--convert-to", format, "/input.rtf"];
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    check(route === "async" ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`), sample);
    assert.equal(hash(route === "async" ? files.get("/input.rtf")! : await readFuseFile(fs, "/input.rtf")), sample.inputSHA256);
  } finally {await fs.destroy();}
});

it("keeps synchronous ODT rejection atomic for East Asian language", () => {
  const input = encode(recorded.cases.find(c => c.name === "odt-asian-nested")!.rtf), saved = encode("previous ODT");
  const files = new Map([["/input.rtf", input], ["/input.odt", saved]]);
  const result = runSofficeCliSync(["--convert-to", "odt", "/input.rtf"], files);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /requires the asynchronous/);
  assert.deepEqual([...files], [["/input.rtf", input], ["/input.odt", saved]]);
});

for (const format of ["docx", "odt"]) for (const mode of ["success", "input limit", "output limit", "cancel", "publish"])
it(`keeps East Asian ${format} output bounded and atomic on ${mode}`, async () => {
  const sample = recorded.cases.find(c => c.name === `${format}-asian-nested`)!, input = encode(sample.rtf), saved = encode("previous output");
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), handles = new Set<unknown>();
  const fs = {...backing,
    async open(...args: Parameters<typeof backing.open>) {
      if (format === "odt" && args[1]?.access === "write") {
        if (mode === "publish") throw failure;
        if (mode === "cancel") controller.abort(failure);
      }
      return backing.open(...args);
    },
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const handle = await backing.createAnonymous!(...args); handles.add(handle.fh); return handle;},
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= (format === "odt" ? 65536 : 16384)); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (mode === "publish") throw failure;
      if (mode === "cancel") controller.abort(failure);
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, `/input.${format}`, saved);
    const execution = runSofficeFileCli(["--convert-to", format, "/input.rtf"], {filesystem: fs, signal: controller.signal, ...sinks,
      limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}});
    if (mode === "success") {assert.equal((await execution).exitCode, 0); check(await readFuseFile(backing, `/input.${format}`), sample);}
    else {await assert.rejects(execution); assert.deepEqual(await readFuseFile(backing, `/input.${format}`), saved);}
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => decode(e.name)).sort(), [`input.${format}`, "input.rtf"].sort());
  } finally {await backing.destroy();}
});

for (const format of ["docx", "odt"]) it(`routes East Asian IDs independently through nested selectors (${format})`, async () => {
  const input = encode(String.raw`{\rtf1\ansi\dntblnsbdb\lang1036\rtlch\lang1025\loch\langfe1041 A{\dbch\lang2052 B{\loch\lang1031 C}D}E{\rtlch\langfe1042 F}G{\dbch\alang1028 H}I}`);
  const files = new Map([["/input.rtf", input]]), original = input.slice();
  const result = await runSofficeCli(["--convert-to", format, "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get(`/input.${format}`)!, format), [..."ABCDEFGHI"].map((text, index) => ({text,
    val: index === 2 ? "de-DE" : "fr-FR", bidi: "ar-SA",
    eastAsia: ["ja-JP", "zh-CN", "zh-CN", "zh-CN", "ja-JP", "ko-KR", "ja-JP", "zh-TW", "ja-JP"][index]
  })));
  assert.deepEqual(input, original);
});

for (const format of ["docx", "odt"]) it(`keeps declared East Asian defaults and ignores invalid IDs (${format})`, async () => {
  const input = encode(String.raw`{\rtf1\ansi\dntblnsbdb\deflangfe1041 A{\langfe3076 B{\plain C}D}E{\langfe-1 F\langfe99999 G\langfe H}I}`);
  const files = new Map([["/input.rtf", input]]);
  const result = await runSofficeCli(["--convert-to", format, "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get(`/input.${format}`)!, format), [..."ABCDEFGHI"].map((text, index) => ({text, ...defaults,
    eastAsia: index === 1 || index === 3 ? "zh-HK" : "ja-JP"
  })));
});

for (const route of ["async", "sync"] as const) it(`restores East Asian scope across paged text and deep groups (${route})`, async () => {
  const source = String.raw`{\rtf1\ansi\dntblnsbdb\langfe1041 ` + "A".repeat(4097) + "{".repeat(40) + String.raw`\dbch\lang2052 B` + "}".repeat(40) + "C}";
  const input = encode(source), files = new Map([["/input.rtf", input]]);
  const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(["--convert-to", "docx", "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const actual = inspect(files.get("/input.docx")!, "docx");
  assert.equal(actual.map(c => c.text).join(""), "A".repeat(4097) + "BC");
  assert.ok(actual.slice(0, 4097).every(c => c.eastAsia === "ja-JP"));
  assert.deepEqual(actual.slice(4097), [{text: "B", ...defaults, eastAsia: "zh-CN"}, {text: "C", ...defaults, eastAsia: "ja-JP"}]);
  assert.deepEqual(input, encode(source));
});

for (const route of ["async", "sync"] as const) it(`preserves East Asian language and field ownership (${route})`, async () => {
  const input = encode(String.raw`{\rtf1\ansi\dntblnsbdb\langfe1041 A{\field{\*\fldinst FORMTEXT}{\fldrslt B}}C}`);
  const files = new Map([["/input.rtf", input]]), original = input.slice();
  const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(["--convert-to", "docx", "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/input.docx")!;
  assert.deepEqual(inspect(output, "docx"), [..."ABC"].map(text => ({text, ...defaults, eastAsia: "ja-JP"})));
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml"))))];
  assert.deepEqual(nodes.filter(n => n.name === "w:fldChar").map(n => attr(n, "w:fldCharType")), ["begin", "separate", "end"]);
  assert.deepEqual(input, original);
});

for (const format of ["docx", "odt"]) it(`preserves unrelated package parts and formatting when adding Asian language (${format})`, async () => {
  const body = String.raw`{\rtf1\ansi\dntblnsbdb{\colortbl;\red51\green102\blue153;}\fs30\b\i\ul\cf1 A{\b0 B}C}`;
  const outputs: Map<string, Uint8Array>[] = [];
  for (const source of [body, body.replace("\\fs30", "\\langfe1041\\fs30")]) {
    const files = new Map([["/input.rtf", encode(source)]]);
    const result = await runSofficeCli(["--convert-to", format, "/input.rtf"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    outputs.push(readZipArchiveEntries(files.get(`/input.${format}`)!));
  }
  const [before, after] = outputs, content = format === "docx" ? "word/document.xml" : "content.xml";
  assert.deepEqual([...after!.keys()], [...before!.keys()]);
  for (const [name, bytes] of before!) if (name !== content) assert.deepEqual(after!.get(name), bytes, name);
  if (format === "docx") {
    const properties = (parts: Map<string, Uint8Array>) => [...elements(parseXml(decode(parts.get(content))))].filter(n => n.name === "w:r").map(run => ({
      text: [...elements(run)].filter(n => n.name === "w:t").map(n => n.text).join(""),
      properties: run.children.find(n => n.name === "w:rPr")?.children.filter(n => n.name !== "w:lang")
    }));
    assert.deepEqual(properties(after!), properties(before!));
  }
});
