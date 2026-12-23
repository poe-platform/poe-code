import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {docxPageInstruction} from "./docx-body-fields.js";
import {formatCounter} from "./retained-docx-numbering.js";

/** Resolve note totals before shaping; the PDF pagination pass reparses on change. */
export function docxNotePageCount(note: XmlElement, total: number): boolean {
  let found = false;
  let field: {instruction: string; result: boolean; emitted: boolean} | undefined;
  const attribute = (node: XmlElement, name: string) => node.attributes.find(attr => attr.localName === name)?.value;
  const value = () => {
    const parsed = docxPageInstruction(field!.instruction);
    if (parsed?.field !== "NUMPAGES") throw new Error(`Unsupported DOCX ${note.localName} field`);
    found = true;
    return formatCounter(total, parsed.numberFormat ?? "decimal");
  };
  const fallback = () => parseXml(`<w:r xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:t>${value()}</w:t></w:r>`);
  const visit = (node: XmlElement): XmlElement[] => {
    if (node.localName === "fldSimple") {
      if (field) throw new Error(`Invalid nested DOCX ${note.localName} field`);
      field = {instruction: attribute(node, "instr") ?? "", result: true, emitted: false};
      value();
      const children = node.children.flatMap(visit);
      if (!field.emitted) children.push(fallback());
      field = undefined;
      return children;
    }
    if (node.localName === "fldChar") {
      const type = attribute(node, "fldCharType");
      if (type === "begin" && !field) field = {instruction: "", result: false, emitted: false};
      else if (type === "separate" && field && !field.result) {value(); field.result = true;}
      else if (type === "end" && field) {
        value();
        const text = field.emitted ? [] : [fallback().children[0]!];
        field = undefined;
        return text;
      } else throw new Error(`Invalid DOCX ${note.localName} field`);
      return [];
    }
    if (node.localName === "instrText") {
      if (!field || field.result || field.instruction.length + node.text.length > 256) throw new Error(`Invalid DOCX ${note.localName} field instruction`);
      field.instruction += node.text;
      return [];
    }
    if (node.localName === "t" && field) {
      if (!field.result || field.emitted) return [];
      const text = value();
      field.emitted = true;
      return [{...node, text, content: [{kind: "text", text}]}];
    }
    const children = node.children.flatMap(visit);
    node.children.splice(0, node.children.length, ...children);
    return [node];
  };
  visit(note);
  if (field) throw new Error(`Invalid unclosed DOCX ${note.localName} field`);
  return found;
}
