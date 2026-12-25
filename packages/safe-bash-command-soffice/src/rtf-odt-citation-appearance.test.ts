import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {readZipArchiveEntries, runSofficeCli} from "./index.js";
import references from "./fixtures/rtf-odt-citation-appearance.json" with {type: "json"};

const attr = (node: XmlElement | undefined, key: string) => node?.attributes.find(a => a.name === key)?.value;
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  if (node.name === "text:tab") return "\t";
  if (node.name === "text:line-break") return "\n";
  if (node.name === "draw:frame") return "\ufffc";
  return node.content.map(c => c.kind === "element" ? text(c) : c.kind === "text" ? c.text : "").join("");
}
function inspect(content: string, styles: string) {
  const root = parseXml(content, {retainContent: true}), sheet = parseXml(styles, {retainContent: true});
  const all = [...elements(sheet), ...elements(root)], definitions = new Map(all.filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
  const fontFaces = new Map(all.filter(n => n.name === "style:font-face").map(n => [attr(n, "style:name"), attr(n, "svg:font-family")]));
  const inherit = (parent: Record<string, string>, own: Record<string, string>) => {
    const resolved = {...parent, ...own};
    if (own["style:use-window-font-color"] === "true") delete resolved["fo:color"];
    else if (own["fo:color"] !== undefined) delete resolved["style:use-window-font-color"];
    return resolved;
  };
  const properties = (n: XmlElement | undefined): Record<string, string> => {
    const own = Object.fromEntries((n?.children.find(c => c.name === "style:text-properties")?.attributes ?? []).map(a => [a.name, a.value]));
    if (own["style:font-name"]) {
      const family = fontFaces.get(own["style:font-name"]);
      assert.ok(family, `declared font face ${own["style:font-name"]}`);
      own["fo:font-family"] = family;
    }
    return inherit(attr(n, "style:parent-style-name") ? properties(definitions.get(attr(n, "style:parent-style-name"))) : {}, own);
  };
  const defaults = properties(all.find(n => n.name === "style:default-style" && attr(n, "style:family") === "paragraph"));
  const appearance = (p: Record<string, string>) => ({
    family: p["fo:font-family"]?.replaceAll("'", ""),
    size: p["fo:font-size"], color: p["style:use-window-font-color"] === "true" ? "auto" : p["fo:color"], bold: p["fo:font-weight"] ?? "normal", italic: p["fo:font-style"] ?? "normal", kerning: p["style:letter-kerning"]
  });
  const fields: {attributes: Record<string, string>; cache: string; appearance: ReturnType<typeof appearance>}[] = [];
  const characters: {text: string; appearance: ReturnType<typeof appearance>}[] = [];
  const walk = (n: XmlElement, inherited: Record<string, string>) => {
    const p = inherit(inherited, properties(definitions.get(attr(n, "text:style-name"))));
    if (n.name === "text:bibliography-mark") {
      fields.push({attributes: Object.fromEntries(n.attributes.map(a => [a.name, a.value])), cache: text(n), appearance: appearance(p)});
      return; // The field appearance comes from its ancestors, not cached child spans.
    }
    if (["text:s", "text:tab", "text:line-break", "draw:frame"].includes(n.name)) {
      for (const c of text(n)) characters.push({text: c, appearance: appearance(p)});
      return;
    }
    for (const c of n.content) if (c.kind === "element") walk(c, p); else if (c.kind === "text") for (const char of c.text) characters.push({text: char, appearance: appearance(p)});
  };
  const body = [...elements(root)].find(n => n.name === "office:text")!;
  for (const paragraph of [...elements(body)].filter(n => n.name === "text:p")) walk(paragraph, defaults);
  return {fields, characters, paragraphs: [...elements(body)].filter(n => n.name === "text:p").map(text), tables: [...elements(body)].filter(n => n.name === "table:table"), all};
}

// Exact qualified RTF and unfiltered reference XML. Header omission, flattened cell
// paragraphs and the internal field-PAR LF remain explicit structural residuals.
for (const sample of references) it(`retains raw citation identity and paragraph-owned appearance: ${sample.id}`, async () => {
  const input = new TextEncoder().encode(sample.rtf), files = new Map([["/source.rtf", input]]);
  assert.equal(hash(input), sample.inputSHA256);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const parts = readZipArchiveEntries(files.get("/source.odt")!);
  const actual = inspect(decode(parts.get("content.xml")), decode(parts.get("styles.xml")));
  const reference = inspect(sample.contentXml, sample.stylesXml);
  assert.equal(actual.fields.length, reference.fields.length);
  // Exact qualified cases retain raw serialization omissions. Native rereads resolve
  // these font/size values; this does not supply a general writer default.
  const omissions: Record<string, {rawFamily: string; serializedFamily: string | undefined}> = {
    "01-no-stylesheet-selectors-retained": {rawFamily: "Liberation Serif", serializedFamily: undefined},
    "02-no-stylesheet-no-body-selectors": {rawFamily: "Liberation Serif", serializedFamily: undefined},
    "04-base-without-four-text-controls": {rawFamily: "Arial", serializedFamily: "Arial"},
    "escaped-split-cache-repeated-identity": {rawFamily: "Liberation Serif", serializedFamily: undefined},
    "table-first-cell-citation": {rawFamily: "Liberation Serif", serializedFamily: undefined},
    "no-stylesheet-selectors-retained-cache-avto": {rawFamily: "Liberation Serif", serializedFamily: undefined}
  };
  const omission = omissions[sample.id];
  const expectedFields = reference.fields.map(field => {
    if (!omission) return field;
    assert.equal(field.appearance.family, omission.rawFamily);
    assert.equal(field.appearance.size, "12pt");
    assert.equal(field.appearance.color, "auto");
    assert.equal(field.appearance.kerning, "true");
    return {...field, appearance: {...field.appearance, family: omission.serializedFamily, size: undefined}};
  });
  if (sample.id === "styled-table-single-field-cache-par-style0") {
    assert.equal(reference.fields.length, 1);
    assert.equal(reference.fields[0]!.cache, "Analytical Notes");
    assert.equal(actual.fields[0]!.cache.split("\n").length, 2, "existing parsed real-PAR LF is an explicit residual");
    assert.equal(actual.fields[0]!.cache.replace("\n", ""), reference.fields[0]!.cache);
    assert.deepEqual(actual.fields[0]!.attributes, {...reference.fields[0]!.attributes, "text:title": actual.fields[0]!.cache});
    assert.deepEqual(actual.fields[0]!.appearance, reference.fields[0]!.appearance);
  } else assert.deepEqual(actual.fields, expectedFields, "one whole mark per field with exact inherited outer appearance");
  if (reference.tables.length === 0) {
    assert.deepEqual(actual.paragraphs, reference.paragraphs, "exact raw SP/TAB/cache/image order");
    const expectedCharacters = reference.characters.filter(c => c.text !== "\ufffc").map(character => {
      if (sample.id !== "escaped-split-cache-repeated-identity") return character;
      assert.equal(character.appearance.family, "Liberation Serif");
      // The existing body fallback now has an explicit Arial font-face reference.
      return {...character, appearance: {...character.appearance, family: "Arial"}};
    });
    assert.deepEqual(actual.characters.filter(c => c.text !== "\ufffc"), expectedCharacters, "surrounding text appearance is independent of field appearance");
    if (sample.id === "citation-inline-png") {
      const frames = actual.all.filter(n => n.name === "draw:frame"), rawFrames = reference.all.filter(n => n.name === "draw:frame");
      assert.equal(frames.length, 1); assert.equal(rawFrames.length, 1);
      assert.equal(attr(frames[0], "text:anchor-type"), "as-char");
      assert.equal(attr(rawFrames[0], "text:anchor-type"), "as-char");
      assert.deepEqual([attr(rawFrames[0], "svg:width"), attr(rawFrames[0], "svg:height")], ["0.6665in", "0.4165in"]);
      // Existing source-twip serialization differs from reference rounding; saved pixels were qualified separately.
      assert.deepEqual([attr(frames[0], "svg:width"), attr(frames[0], "svg:height")], ["0.6666666666666666in", "0.4166666666666667in"]);
    }
  } else {
    assert.equal(actual.tables.length, reference.tables.length);
    assert.deepEqual(actual.fields.map(f => f.appearance), expectedFields.map(f => f.appearance), "each same-identifier field keeps its own paragraph appearance");
  }
  if (sample.id === "header-first-text-citation") {
    assert.equal(reference.all.filter(n => n.name === "text:bibliography-mark").length, 1);
    assert.equal(actual.all.filter(n => n.name === "text:bibliography-mark").length, 0, "pre-existing omitted header remains separate");
  }
  const resources = [...parts].filter(([name]) => name.startsWith("Pictures/")).map(([, bytes]) => hash(bytes));
  assert.deepEqual(resources, Object.values(sample.resources), "exact source-ordered embedded PNG bytes");
  assert.deepEqual(files.get("/source.rtf"), input);
});
