import { fieldAttribute, type ParsedField } from "./field-parser.js";
import type { XmlElement } from "./package-xml.js";
import { storedBooleanValue, storedIntegerIdentity } from "./stored-lexical.js";
import { UnsupportedEditError } from "./xml-write.js";

/** Form state lives on the begin marker, independently of the cached result. */
export function fieldCheckbox(field: ParsedField) {
  const fail = (): never => { throw new UnsupportedEditError("Malformed or unsupported legacy checkbox field."); };
  if (field.form !== "complex" || field.instruction.trim().toUpperCase() !== "FORMCHECKBOX" || field.nested.length || field.instructionNested) fail();
  const children = (node: XmlElement, allowed: readonly string[]) => {
    const found = new Map<string, XmlElement>();
    for (const child of node.children) {
      if (child.namespace !== node.namespace || !allowed.includes(child.localName) || found.has(child.localName)) fail();
      found.set(child.localName, child);
    }
    if (node.content.some(part => (part.kind === "text" || part.kind === "cdata") && part.text.trim())) fail();
    return found;
  };
  const marker = children(field.node, ["ffData"]);
  const data = marker.get("ffData") ?? fail();
  const properties = children(data, ["name", "enabled", "calcOnExit", "entryMacro", "exitMacro", "helpText", "statusText", "checkBox"]);
  const box = properties.get("checkBox") ?? fail();
  const states = children(box, ["size", "sizeAuto", "default", "checked"]);
  for (const node of [...properties.values(), ...states.values()]) {
    if (node !== box && (node.children.length || node.text.trim())) fail();
    if (node.attributes.some(attribute => attribute.namespace !== "http://www.w3.org/2000/xmlns/" &&
      (node === box || attribute.namespace !== node.namespace || attribute.localName !== "val"))) fail();
  }
  if (data.attributes.some(attribute => attribute.namespace !== "http://www.w3.org/2000/xmlns/")) fail();
  if (Number(states.has("size")) + Number(states.has("sizeAuto")) !== 1) fail();
  const order = box.children.map(node => ["size", "sizeAuto", "default", "checked"].indexOf(node.localName));
  if (order.some((value, index) => index > 0 && value < order[index - 1]!)) fail();
  if (states.has("size")) {
    const size = storedIntegerIdentity(fieldAttribute(states.get("size")!, "val"));
    if (size === undefined || size.startsWith("-")) fail();
  }
  const boolean = (node: XmlElement | undefined, absent: boolean) => {
    if (!node) return absent;
    return storedBooleanValue(fieldAttribute(node, "val") ?? "true") ?? fail();
  };
  const defaultChecked = boolean(states.get("default"), false);
  const checkedNode = states.get("checked");
  boolean(properties.get("calcOnExit"), true);
  boolean(states.get("sizeAuto"), true);
  return { box, checkedNode, checked: boolean(checkedNode, defaultChecked), enabled: boolean(properties.get("enabled"), true) };
}
