import type { OfficeElement, OfficeXml } from "./retained-office-xml.js";

export interface DocxRuby {
  id: number;
  annotation: boolean;
  alignment: "center" | "left" | "right" | "distributeSpace" | "distributeLetter";
  size?: number | undefined;
}

export function docxRubyAlignment(value = "center"): DocxRuby["alignment"] {
  if (value === "center" || value === "left" || value === "right" || value === "distributeSpace" || value === "distributeLetter") return value;
  throw new Error(`Unsupported DOCX ruby alignment: ${value}`);
}

/** Ruby contains nested runs. Keep their properties separate from the wrapper. */
export async function* docxRubyRuns(xml: OfficeXml, parent: OfficeElement): AsyncGenerator<OfficeElement> {
  for await (const run of xml.elements(parent.open + 1, parent.end, ["r", "oMath", "oMathPara"])) {
    for await (const ruby of xml.elements(run.open + 1, run.end, ["ruby"])) {
      yield {...run, end: ruby.first};
      // Nested ruby is not a Word ruby content model; avoid recursive input stacks.
      for await (const ignored of xml.elements(ruby.open + 1, ruby.end, ["ruby"]))
        throw new Error("Unsupported nested DOCX ruby");
      yield* xml.elements(ruby.open + 1, ruby.end, ["r"]);
    }
    // Revisit the wrapper so text after its final ruby keeps the outer style.
    yield run;
  }
}
