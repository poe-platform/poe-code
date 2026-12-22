import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {readZipArchiveEntries, runSofficeCli} from "./index.js";
import recorded from "./fixtures/rtf-odt-empty-marker-properties.json" with {type: "json"};

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(xml: string, stylesXml: string) {
  const root = parseXml(xml, {retainContent: true});
  const nodes = [...elements(parseXml(stylesXml, {retainContent: true})), ...elements(root)];
  const styles = new Map(nodes.filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
  const properties = (name: string | undefined): Record<string, string> => {
    const style = styles.get(name);
    return style ? {...properties(attr(style, "style:parent-style-name")), ...Object.fromEntries((style.children.find(n => n.name === "style:text-properties")?.attributes ?? []).map(a => [a.name, a.value]))} : {};
  };
  const read = (node: XmlElement, inherited: Record<string, string> = {}): {text: string; properties: Record<string, string>}[] => {
    const effective = {...inherited, ...properties(attr(node, "text:style-name"))}, token = (text: string) => ({text, properties: effective});
    if (node.name === "text:s") return Array.from({length: Number(attr(node, "text:c") ?? 1)}, () => token(" "));
    if (node.name === "text:tab") return [token("\t")];
    if (node.name === "text:line-break") return [token("\n")];
    if (node.name === "draw:frame") return [];
    return node.content.flatMap(c => c.kind === "element" ? read(c, effective) : c.kind === "text" ? [...c.text].map(token) : []);
  };
  // Resolve style references to their full definitions. Only definition names
  // are omitted: attributes, inherited styles and all paragraph children stay.
  const canonical = (node: XmlElement, definition = false): unknown => [node.name,
    node.attributes.filter(a => !definition || a.name !== "style:name").map(a => [a.name,
      (a.name === "text:style-name" || a.name === "style:parent-style-name") && styles.has(a.value) ? canonical(styles.get(a.value)!, true) : a.value
    ]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    node.content.map(c => c.kind === "element" ? canonical(c) : c.kind === "text" ? c.text : c)
  ];
  return [...elements(root)].filter(n => n.name === "text:p" || n.name === "text:h").map(node => {
    const characters = read(node);
    return {text: characters.map(c => c.text).join(""), characters,
      marker: {...properties(attr(node, "text:style-name")), ...properties(attr(node, "loext:marker-style-name"))}, xml: canonical(node)};
  });
}

for (const [group, samples] of [["existing43", recorded.records], ["decoration4", recorded.decorations]] as const)
for (const sample of samples) it(`retains qualified empty PAR marker properties (${group}): ${sample.id}`, async () => {
  const input = new TextEncoder().encode(sample.rtf), files = new Map([["/input.rtf", input]]);
  assert.equal(hash(input), sample.inputSHA256);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  const bytes = files.get("/input.odt")!, parts = readZipArchiveEntries(bytes);
  const actual = inspect(new TextDecoder().decode(parts.get("content.xml")), new TextDecoder().decode(parts.get("styles.xml")));
  const before = inspect(sample.before.xml, sample.before.stylesXml);
  assert.deepEqual(files.get("/input.rtf"), input);
  assert.deepEqual([...parts.keys()].sort(), Object.keys(sample.before.parts).sort());
  for (const [name, digest] of Object.entries(sample.before.parts)) if (name !== "content.xml") assert.equal(hash(parts.get(name)!), digest, name);
  assert.deepEqual(actual.map(p => p.text), before.map(p => p.text), "no paragraph/text migration or repair of the recorded spacing/image residuals");
  assert.deepEqual(actual.filter(p => p.text.replaceAll(" ", "") !== "").map(p => p.xml), before.filter(p => p.text.replaceAll(" ", "") !== "").map(p => p.xml), "complete existing nonblank paragraph XML and recursive style definitions stay exact");
  assert.deepEqual(actual.flatMap(p => p.characters), before.flatMap(p => p.characters), "painted characters, including SP-only runs, keep every property");
  for (const expected of sample.expectedMarkers) {
    const paragraph = actual[expected.index]!;
    assert.equal(paragraph.text, expected.text);
    assert.deepEqual(Object.fromEntries(Object.keys(expected.expectedProperties).map(name => [name, paragraph.marker[name]])), expected.expectedProperties, `paragraph ${expected.index}: every qualified marker property`);
    if ("fo:color" in expected.expectedProperties) assert.equal(paragraph.marker["style:use-window-font-color"], undefined, "explicit marker color is not automatic");
    else assert.equal(paragraph.marker["fo:color"], undefined, "automatic marker color is not an explicit black substitution");
  }
  if (!sample.expectedMarkers.length) assert.equal(hash(bytes), sample.before.sha256, "unchanged batch companion");
});
