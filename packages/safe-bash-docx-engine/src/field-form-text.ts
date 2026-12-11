import type { DocumentBudget } from "./budget.js";
import { fieldAttribute, type ParsedField } from "./field-parser.js";
import type { DocxOperationArguments } from "./operation-types.js";
import type { XmlElement } from "./package-xml.js";
import { storedBooleanValue, storedIntegerIdentity } from "./stored-lexical.js";
import { UnsupportedEditError } from "./xml-write.js";

/** Enter ordinary text without changing the live form's definition or default. */
export function assertLegacyTextFieldEditable(field: ParsedField, options: DocxOperationArguments<"fields.set">, budget: DocumentBudget): void {
  if (field.form !== "complex" || !field.formData || field.locked || field.nested.length || field.instructionNested ||
    field.instruction.trim().toUpperCase() !== "FORMTEXT" || options.kind !== undefined || options.target !== undefined || options.levels !== undefined ||
    field.node.children.length !== 1)
    throw new UnsupportedEditError("Only ordinary, unnested legacy text form values can be filled.");
  const properties = (owner: XmlElement, allowed: readonly string[]) => {
    if (owner.attributes.length || owner.text.trim()) throw new UnsupportedEditError("Unsupported legacy text form definition.");
    const result = new Map<string, XmlElement>();
    for (const child of owner.children) {
      budget.charge("work", 1);
      if (child.namespace !== field.node.namespace || !allowed.includes(child.localName) || result.has(child.localName) ||
        child.text.trim() || child.localName !== "textInput" && child.children.length ||
        child.attributes.some(attribute => attribute.namespace !== child.namespace || attribute.localName !== "val"))
        throw new UnsupportedEditError("Unsupported legacy text form definition.");
      result.set(child.localName, child);
    }
    return result;
  };
  const data = properties(field.formData, ["name", "enabled", "calcOnExit", "textInput"]);
  const enabled = data.get("enabled"), calculate = data.get("calcOnExit"), textInput = data.get("textInput");
  if (!textInput || enabled && storedBooleanValue(fieldAttribute(enabled, "val") ?? "true") !== true ||
    calculate && storedBooleanValue(fieldAttribute(calculate, "val") ?? "true") === null)
    throw new UnsupportedEditError("Legacy text form is disabled or has unsupported settings.");
  const text = properties(textInput, ["type", "default", "maxLength", "format"]);
  for (const property of text.values()) if (fieldAttribute(property, "val") === undefined)
    throw new UnsupportedEditError("Legacy text form property is missing its value.");
  const type = text.get("type"), format = text.get("format"), maximum = text.get("maxLength");
  if (type && fieldAttribute(type, "val") !== "regular" || format && fieldAttribute(format, "val") !== "")
    throw new UnsupportedEditError("Only regular legacy text forms without value formatting can be filled.");
  const maximumValue = maximum ? storedIntegerIdentity(fieldAttribute(maximum, "val")) : "0";
  const limit = maximumValue === undefined ? NaN : Number(maximumValue);
  if (!Number.isSafeInteger(limit) || limit < 0)
    throw new UnsupportedEditError("Unsupported legacy text form maximum length.");
  if (options.result !== undefined) {
    budget.charge("work", options.result.length);
    let length = 0;
    for (const character of options.result) {
      if ("\t\r\n".includes(character)) throw new UnsupportedEditError("Legacy text forms require single-line text.");
      length++;
    }
    if (limit && length > limit) throw new UnsupportedEditError("Entered value exceeds the legacy text form maximum length.");
  }
}
