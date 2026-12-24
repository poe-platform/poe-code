import type { XmlElement } from "@poe-code/safe-fs/xml";
import { docxRunSize } from "./docx-run-size.js";
import type { OfficeElement, OfficeXml } from "./retained-office-xml.js";

export interface DocxRuby {
  id: number;
  annotation: boolean;
  alignment: "center" | "left" | "right" | "distributeSpace" | "distributeLetter";
  size?: number | undefined;
  baseSize?: number | undefined;
}

export function docxRubyAlignment(value = "center"): DocxRuby["alignment"] {
  if (value === "center" || value === "left" || value === "right" || value === "distributeSpace" || value === "distributeLetter") return value;
  throw new Error(`Unsupported DOCX ruby alignment: ${value}`);
}

/** Ruby and text boxes contain nested runs with their own properties. */
export async function* docxRubyRuns(xml: OfficeXml, parent: OfficeElement): AsyncGenerator<OfficeElement> {
  for await (const run of xml.elements(parent.open + 1, parent.end, ["r", "oMath", "oMathPara"])) {
    for await (const ruby of xml.elements(run.open + 1, run.end, ["ruby", "txbxContent"])) {
      yield {...run, end: ruby.first};
      // Nested ruby is not a Word ruby content model; avoid recursive input stacks.
      if (await xml.name(ruby.name) === "ruby") for await (const ignored of xml.elements(ruby.open + 1, ruby.end, ["ruby"]))
        throw new Error("Unsupported nested DOCX ruby");
      yield* xml.elements(ruby.open + 1, ruby.end, ["r"]);
    }
    // Revisit the wrapper so text after its final ruby keeps the outer style.
    yield run;
  }
}

/** Buffered notes keep the enclosing run on either side of each ruby pair. */
export function* docxRubyNoteRuns(parent: XmlElement, ruby?: DocxRuby): Generator<{run: XmlElement; ruby: DocxRuby | undefined}> {
  let id = 0;
  for (const run of parent.children) {
    if (run.localName === "bookmarkStart" || run.localName === "bookmarkEnd") {yield {run, ruby}; continue;}
    if (run.localName !== "r") continue;
    let children: XmlElement[] = [];
    const properties = run.children.filter(child => child.localName === "rPr");
    for (const child of run.children) {
      if (child.localName !== "ruby") { children.push(child); continue; }
      if (ruby) throw new Error("Unsupported nested DOCX ruby");
      if (children.some(node => node.localName !== "rPr")) yield {run: {...run, children}, ruby};
      children = [...properties];
      const settings = child.children.find(node => node.localName === "rubyPr");
      const value = (name: string) => settings?.children.find(node => node.localName === name)?.attributes.find(attr => attr.localName === "val")?.value;
      const alignment = docxRubyAlignment(value("rubyAlign")), pairId = id++;
      for (const part of child.children) if (part.localName === "rt" || part.localName === "rubyBase") {
        const annotation = part.localName === "rt", size = value(annotation ? "hps" : "hpsBaseText");
        yield* docxRubyNoteRuns(part, {id: pairId, annotation, alignment, size: size === undefined ? undefined : docxRunSize(size)});
      }
    }
    if (children.some(node => node.localName !== "rPr")) yield {run: {...run, children}, ruby};
  }
}
