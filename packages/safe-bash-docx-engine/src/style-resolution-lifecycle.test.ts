import { expect, it, vi } from "vitest";
import { Document, DocumentPartView, WD_STYLE_TYPE, openDocumentStyleModel, StaleHandleError } from "./index.js";
import { paragraph, textContext, textFixture, w } from "../tests/fixtures/text.js";
import { readPackage } from "../tests/assertions.js";

const name = (localName: string) => ({ namespaceURI: w, localName });
const definition = (id: string, type = "paragraph", attributes = "") =>
  `<w:style w:styleId="${id}" w:type="${type}" ${attributes}><w:name w:val="${id}"/></w:style>`;
const fixture = (styles: string, strict = false) => textFixture(paragraph("Retained café 日本"), {
  styles: { kind: "styles", xml: `<w:styles xmlns:w="${w}">${styles}</w:styles>` }
}, strict);

it("refreshes ID, type, default and name lookups after edits and insertion/removal changes order", async () => {
  const { styles } = await openDocumentStyleModel(await fixture(definition("First", "paragraph", 'w:default="1"') + definition("Last", "paragraph", 'w:default="1"')), textContext);
  const first = styles.get_by_id("First", WD_STYLE_TYPE.PARAGRAPH)!, last = styles.default(WD_STYLE_TYPE.PARAGRAPH)!;
  expect(last.name).toBe("Last");
  last.style_id = "Renamed";
  last.name = "Changed name";
  expect(styles.get_by_id("Renamed", WD_STYLE_TYPE.PARAGRAPH)?.equals(last)).toBe(true);
  expect(styles.at("Changed name").equals(last)).toBe(true);
  last.element.set_attribute(name("default"), "0");
  expect(styles.get_by_id("Last", WD_STYLE_TYPE.PARAGRAPH)?.equals(first)).toBe(true);
  last.element.set_attribute(name("type"), "character");
  expect(styles.get_by_id("Renamed", WD_STYLE_TYPE.CHARACTER)?.equals(last)).toBe(true);
  expect(styles.get_by_id("Renamed", WD_STYLE_TYPE.PARAGRAPH)?.equals(first)).toBe(true);
  last.element.set_attribute(name("default"), "1");
  expect(styles.default(WD_STYLE_TYPE.CHARACTER)?.equals(last)).toBe(true);
  const added = styles.element.insert(0, { kind: "element", name: name("style"), attributes: [
    { name: name("styleId"), value: "Inserted" }, { name: name("default"), value: "1" }
  ] });
  const inserted = styles.get_by_id("Inserted", WD_STYLE_TYPE.PARAGRAPH)!;
  expect(first.name).toBe("First");
  expect(styles.default(WD_STYLE_TYPE.PARAGRAPH)?.equals(first)).toBe(true);
  first.delete();
  expect(() => first.style_id).toThrow(StaleHandleError);
  expect(styles.default(WD_STYLE_TYPE.PARAGRAPH)?.equals(inserted)).toBe(true);
  expect(() => added.remove()).toThrow(StaleHandleError);
  styles.element.children[0]!.remove();
  expect(() => inserted.style_id).toThrow(StaleHandleError);
  expect(styles.default(WD_STYLE_TYPE.PARAGRAPH)).toBeNull();
  const replacement = styles.add_style("Replacement", WD_STYLE_TYPE.PARAGRAPH);
  replacement.element.set_attribute(name("default"), "true");
  expect(styles.default(WD_STYLE_TYPE.PARAGRAPH)?.equals(replacement)).toBe(true);
  expect(last.name).toBe("Changed name");
});

it("discards populated indexes on rollback even when the next edit repeats the revision number", async () => {
  const document = await Document(await fixture(definition("First", "paragraph", 'w:default="1"')), textContext);
  const styles = document.styles, first = styles.default(WD_STYLE_TYPE.PARAGRAPH)!, before = styles.part.blob;
  let transient: typeof first | undefined;
  expect(() => document.store.transaction(() => {
    first.style_id = "Uncommitted";
    transient = styles.add_style("Uncommitted", WD_STYLE_TYPE.CHARACTER);
    expect(styles.get_by_id("Uncommitted", WD_STYLE_TYPE.PARAGRAPH)?.equals(first)).toBe(true);
    expect(styles.get_by_id(transient.style_id, WD_STYLE_TYPE.CHARACTER)?.equals(transient)).toBe(true);
    throw new Error("Rollback");
  })).toThrow("Rollback");
  expect(styles.part.blob).toEqual(before);
  expect(first.style_id).toBe("First");
  expect(() => transient!.style_id).toThrow(StaleHandleError);
  first.style_id = "Committed";
  expect(styles.get_by_id("Committed", WD_STYLE_TYPE.PARAGRAPH)?.equals(first)).toBe(true);
  expect(styles.default(WD_STYLE_TYPE.PARAGRAPH)?.style_id).toBe("Committed");
});

it("keeps duplicate IDs ordered by requested type and rejects ambiguous names", async () => {
  const { styles } = await openDocumentStyleModel(await fixture(
    definition("Same", "character") + definition("Same") + definition("Same") + definition("Fallback", "paragraph", 'w:default="1"')
  ), textContext);
  const handles = [...styles];
  expect(styles.get_by_id("Same", WD_STYLE_TYPE.CHARACTER)?.equals(handles[0])).toBe(true);
  expect(styles.get_by_id("Same", WD_STYLE_TYPE.PARAGRAPH)?.equals(handles[1])).toBe(true);
  expect(() => styles.at("Same")).toThrow("ambiguous");
  handles[1]!.delete();
  expect(styles.get_by_id("Same", WD_STYLE_TYPE.PARAGRAPH)?.equals(handles[2])).toBe(true);
  handles[2]!.delete();
  expect(styles.get_by_id("Same", WD_STYLE_TYPE.PARAGRAPH)?.name).toBe("Fallback");
});

it("preserves lazy stored-type and default-boolean errors without poisoning unrelated ID lookups", async () => {
  const { styles } = await openDocumentStyleModel(await fixture(definition("Good") + definition("Bad", "unknown")), textContext);
  expect(styles.get_by_id("Good", WD_STYLE_TYPE.PARAGRAPH)?.name).toBe("Good");
  expect(() => styles.get_by_id("Bad", WD_STYLE_TYPE.PARAGRAPH)).toThrow("Unknown stored style type");
  expect(() => styles.default(WD_STYLE_TYPE.PARAGRAPH)).toThrow("Unknown stored style type");
  styles.at("Bad").element.set_attribute(name("type"), "character");
  styles.at("Bad").element.set_attribute(name("default"), "invalid");
  expect(styles.default(WD_STYLE_TYPE.PARAGRAPH)).toBeNull();
  expect(() => styles.default(WD_STYLE_TYPE.CHARACTER)).toThrow("Invalid stored document boolean");
  expect(styles.get_by_id("Bad", WD_STYLE_TYPE.CHARACTER)?.name).toBe("Bad");
});

it.each([false, true])("indexes only active MCE style branches and preserves publication bytes; strict=%s", async strict => {
  const input = await fixture(`<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">
    <mc:Choice Requires="w">${definition("Active", "paragraph", 'w:default="1"')}</mc:Choice>
    <mc:Fallback>${definition("Inactive", "paragraph", 'w:default="1"')}</mc:Fallback>
  </mc:AlternateContent>`, strict);
  const original = input.slice(), model = await openDocumentStyleModel(input, textContext);
  for (let index = 0; index < 3; index++) {
    expect(model.styles.default(WD_STYLE_TYPE.PARAGRAPH)?.name).toBe("Active");
    expect(model.styles.get_by_id("Inactive", WD_STYLE_TYPE.PARAGRAPH)?.name).toBe("Active");
    expect([...model.styles].map(style => style.name)).toEqual(["Active"]);
  }
  const output: Uint8Array[] = [];
  await model.save({ async write(bytes) { output.push(bytes.slice()); } });
  expect(readPackage(new Uint8Array(Buffer.concat(output)))).toEqual(readPackage(original));
  expect(input).toEqual(original);
});

it("keeps cached styles private to their owner and prevents mutation while publishing", async () => {
  const model = await openDocumentStyleModel(undefined, textContext), other = await openDocumentStyleModel(undefined, textContext);
  const first = model.styles.default(WD_STYLE_TYPE.PARAGRAPH)!, second = other.styles.default(WD_STYLE_TYPE.PARAGRAPH)!;
  expect(first.equals(second)).toBe(false);
  const write = vi.fn(async () => {
    expect(model.styles.default(WD_STYLE_TYPE.PARAGRAPH)?.equals(first)).toBe(true);
    expect(() => { first.name = "Forbidden"; }).toThrow("committing");
    expect(second.name).toBe("Normal");
  });
  await model.save({ write });
  expect(write).toHaveBeenCalled();
  first.name = "After publication";
  expect(model.styles.default(WD_STYLE_TYPE.PARAGRAPH)?.name).toBe("After publication");
  expect(other.styles.default(WD_STYLE_TYPE.PARAGRAPH)?.name).toBe("Normal");
});

it("keeps separate document stories' style owners independent within one package", async () => {
  const document = await Document(await fixture(definition("Normal", "paragraph", 'w:default="1"')), textContext);
  const appendix = await DocumentPartView.load("/appendix.xml", document.part.content_type, document.part.blob, document.part.package);
  const mainStyles = document.styles, appendixStyles = appendix.styles;
  const main = mainStyles.default(WD_STYLE_TYPE.PARAGRAPH)!, other = appendixStyles.default(WD_STYLE_TYPE.PARAGRAPH)!;
  expect(main.equals(other)).toBe(false);
  other.name = "Appendix normal";
  expect(appendix.document.paragraphs[0]!.style?.name).toBe("Appendix normal");
  expect(document.paragraphs[0]!.style?.name).toBe("Normal");
  main.name = "Main normal";
  expect(document.paragraphs[0]!.style?.name).toBe("Main normal");
  expect(appendix.document.paragraphs[0]!.style?.name).toBe("Appendix normal");
});
