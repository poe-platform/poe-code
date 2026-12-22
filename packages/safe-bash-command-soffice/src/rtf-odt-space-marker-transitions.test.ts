import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {readZipArchiveEntries, runSofficeCli} from "./index.js";
import recorded from "./fixtures/rtf-odt-space-marker-transitions.json" with {type: "json"};
import originals from "./fixtures/rtf-odt-empty-paragraphs.json" with {type: "json"};

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(xml: string, stylesXml: string) {
  const root = parseXml(xml, {retainContent: true});
  const styles = new Map([...elements(parseXml(stylesXml, {retainContent: true})), ...elements(root)]
    .filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
  const properties = (name: string | undefined): Record<string, string> => {
    const style = styles.get(name);
    return style ? {...properties(attr(style, "style:parent-style-name")), ...Object.fromEntries((style.children.find(n => n.name === "style:text-properties")?.attributes ?? []).map(a => [a.name, a.value]))} : {};
  };
  const defaults = Object.fromEntries([...elements(parseXml(stylesXml))].filter(n => n.name === "style:default-style" && attr(n, "style:family") === "paragraph")
    .flatMap(n => n.children.filter(c => c.name === "style:text-properties").flatMap(c => c.attributes.map(a => [a.name, a.value]))));
  const selected = (p: Record<string, string>) => ({family: p["fo:font-family"] ?? p["style:font-name"] ?? null,
    size: p["fo:font-size"] ?? null, kerning: p["style:letter-kerning"] ?? null, underline: p["style:text-underline-style"] ?? null});
  // Qualified reopens distinguish an absent normal/none spelling from lost
  // authored font, emphasis and decoration. Marker-none is checked separately.
  const paint = (p: Record<string, string>) => {
    const underline = p["style:text-underline-style"] ?? "none", strike = p["style:text-line-through-style"] ?? "none";
    return {...selected(p), underline, weight: p["fo:font-weight"] ?? "normal", style: p["fo:font-style"] ?? "normal",
      color: p["style:use-window-font-color"] === "true" ? "auto" : p["fo:color"] ?? "auto",
      underlineType: underline === "none" ? null : p["style:text-underline-type"] ?? "single",
      underlineWidth: underline === "none" ? null : p["style:text-underline-width"] ?? "auto",
      underlineColor: underline === "none" ? null : p["style:text-underline-color"] ?? "font-color",
      underlineMode: p["style:text-underline-mode"] ?? "continuous", strike,
      strikeType: strike === "none" ? null : p["style:text-line-through-type"] ?? "single",
      strikeMode: p["style:text-line-through-mode"] ?? "continuous"};
  };
  const read = (node: XmlElement, inherited: Record<string, string>, paragraph: Record<string, string>, replaceSpan: boolean): {text: string; properties: Record<string, string>}[] => {
    const effective = {...(replaceSpan && node.name === "text:span" ? paragraph : inherited), ...properties(attr(node, "text:style-name"))}, token = (text: string) => ({text, properties: effective});
    if (node.name === "text:s") return Array.from({length: Number(attr(node, "text:c") ?? 1)}, () => token(" "));
    return node.content.flatMap(c => c.kind === "element" ? read(c, effective, paragraph, replaceSpan) : c.kind === "text" ? [...c.text].map(token) : []);
  };
  const canonical = (node: XmlElement, definition = false): unknown => [node.name,
    node.attributes.filter(a => !definition || a.name !== "style:name").map(a => [a.name,
      (a.name === "text:style-name" || a.name === "style:parent-style-name") && styles.has(a.value) ? canonical(styles.get(a.value)!, true) : a.value
    ]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    node.content.map(c => c.kind === "element" ? canonical(c) : c.kind === "text" ? c.text : c)
  ];
  const paragraphs = [...elements(root)].filter(n => n.name === "text:p" || n.name === "text:h");
  return paragraphs.map(node => {
    const paragraph = {...defaults, ...properties(attr(node, "text:style-name"))};
    const characters = read(node, paragraph, paragraph, false);
    const markerProperties = {...paragraph, ...properties(attr(node, "loext:marker-style-name"))};
    return {marker: selected(markerProperties), markerProperties,
      characters: characters.map(c => ({text: c.text, ...selected(c.properties)})),
      painted: characters.map(c => ({text: c.text, ...paint(c.properties)})),
      // The singleton-SP XML discriminators demonstrate replacement by the
      // innermost text style. Multi-SP reopens are separate preservation controls.
      standalone: read(node, paragraph, paragraph, true).map(c => ({text: c.text, ...paint(c.properties)})),
      xml: canonical(node)};
  });
}

for (const sample of recorded) it(`separates authored SP formatting from the real PAR marker: ${sample.id}`, async () => {
  const input = new TextEncoder().encode(sample.rtf), files = new Map([["/input.rtf", input]]);
  assert.equal(hash(input), sample.inputSHA256);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  assert.deepEqual(files.get("/input.rtf"), input);
  const parts = readZipArchiveEntries(files.get("/input.odt")!);
  const baseline = sample.before2644 ?? sample.before579e!;
  assert.deepEqual([...parts.keys()].sort(), Object.keys(baseline.parts).sort());
  for (const [name, digest] of Object.entries(baseline.parts)) if (name !== "content.xml") assert.equal(hash(parts.get(name)!), digest, name);
  const actual = inspect(new TextDecoder().decode(parts.get("content.xml")), new TextDecoder().decode(parts.get("styles.xml")));
  const before = inspect(baseline.xml, baseline.stylesXml);
  assert.deepEqual(actual.filter(p => p.characters.some(c => c.text !== " ")).map(p => p.xml), before.filter(p => p.characters.some(c => c.text !== " ")).map(p => p.xml), "complete nonblank paragraph XML remains exact");
  if (sample.before579e) {
    assert.deepEqual(actual.map(p => p.markerProperties), before.map(p => p.markerProperties), "mixed-space controls retain every 579e marker property");
    if (sample.id === "mixed-space-emphasis") assert.deepEqual([before[0]!.marker.underline, sample.expected[0]!.marker.underline], ["none", null], "recorded marker spelling difference remains distinct from painted-SP preservation");
  } else assert.deepEqual(actual.map(p => p.marker), sample.expected.map(p => p.marker), "qualified marker properties; underline-none stays explicit");
  if (sample.before2644) assert.deepEqual(actual.map(p => ({marker: p.marker, characters: p.characters})), sample.expected, "original two transition expectations stay unchanged");
  assert.deepEqual(actual.map(p => p.painted), sample.expectedPainted, "all authored SP font/emphasis/color/kerning/decoration properties");
  if (sample.before2644) assert.deepEqual(actual.map(p => p.standalone), sample.expectedPainted, "singleton SP must carry its complete style without outer-span inheritance");
});

const spaceCases = [...originals.records, ...originals.markerEmphasis].filter(sample => sample.insertions.some(p => p.text.length && p.text.replaceAll(" ", "") === ""));
for (const sample of [...spaceCases, ...originals.pageIntersections.filter(c => c.realText === " ")])
it(`retains qualified painted SP properties through the singleton import boundary: ${sample.id}`, async () => {
  const input = new TextEncoder().encode(sample.rtf), files = new Map([["/input.rtf", input]]);
  assert.ok(sample.reference);
  assert.equal(hash(input), sample.inputSHA256);
  assert.equal(hash(new TextEncoder().encode(sample.reference.xml)), sample.reference.parts["content.xml"]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  assert.deepEqual(files.get("/input.rtf"), input);
  const parts = readZipArchiveEntries(files.get("/input.odt")!);
  const actual = inspect(new TextDecoder().decode(parts.get("content.xml")), new TextDecoder().decode(parts.get("styles.xml")));
  const reference = inspect(sample.reference.xml, sample.reference.stylesXml), before = inspect(sample.before.xml, sample.before.stylesXml);
  assert.deepEqual(actual.map(p => p.characters.map(c => c.text).join("")), reference.map(p => p.characters.map(c => c.text).join("")));
  assert.deepEqual(actual.filter(p => p.characters.some(c => c.text !== " ")).map(p => p.xml), before.filter(p => p.characters.some(c => c.text !== " ")).map(p => p.xml), "complete nonblank paragraph XML remains exact");
  for (const [index, paragraph] of reference.entries()) {
    if (!paragraph.characters.length || paragraph.characters.some(c => c.text !== " ")) continue;
    assert.deepEqual(actual[index]!.painted, paragraph.painted, "painted SP expectations come from reference SP ancestry, independently of the marker");
    if (paragraph.characters.length === 1) assert.deepEqual(actual[index]!.standalone, paragraph.painted, "singleton SP font, size and emphasis survive innermost-style replacement");
  }
});
