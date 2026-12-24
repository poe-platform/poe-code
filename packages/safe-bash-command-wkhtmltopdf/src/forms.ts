import { cosArray, cosBool, cosDict, cosName, cosNumber, cosStream, cosString, dictGet, dictSet, type PdfDocument } from "@poe-code/pdf-ast";

export interface HtmlControl {
  type: "text" | "password" | "checkbox" | "textarea";
  name: string;
  value: string;
  checked: boolean;
  readonly: boolean;
  maxLength?: number;
  width: number;
  height: number;
  fontSize: number;
}

/** Attach the same terminal field to the page annotations and document AcroForm. */
export function addFormControl(doc: PdfDocument, page: ReturnType<PdfDocument["addPage"]>, control: HtmlControl, rect: number[], zoom: number): void {
  const catalog = doc.cos.resolveDict(doc.cos.rootRef)!;
  let form = doc.cos.resolveDict(dictGet(catalog, "AcroForm"));
  if (!form) {
    const font = doc.cos.allocateObject(cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica"), Encoding: cosName("WinAnsiEncoding") }));
    form = cosDict({ Fields: cosArray([]), NeedAppearances: cosBool(true),
      DR: cosDict({ Font: cosDict({ Helv: font }) }), DA: cosString("/Helv 0 Tf 0 g") });
    dictSet(catalog, "AcroForm", doc.cos.allocateObject(form));
  }
  const checkbox = control.type === "checkbox";
  const field = cosDict({
    Type: cosName("Annot"), Subtype: cosName("Widget"), P: page.ref, F: cosNumber(4),
    FT: cosName(checkbox ? "Btn" : "Tx"), T: cosString(control.name),
    Rect: cosArray(rect.map(n => cosNumber(n))),
    Ff: cosNumber((control.readonly ? 1 : 0) | (control.type === "password" ? 8192 : 0) | (control.type === "textarea" ? 4096 : 0)),
  });
  if (checkbox) {
    const state = cosName(control.checked ? "Yes" : "Off");
    dictSet(field, "V", state);
    dictSet(field, "AS", state);
    const width = rect[2]! - rect[0]!, height = rect[3]! - rect[1]!;
    const normal = cosDict({});
    for (const name of ["Off", "Yes"]) {
      const border = `0 G 1 g 0 0 ${width} ${height} re B\n`;
      const mark = name === "Yes" ? `0 G 1 w 1 1 m ${width - 1} ${height - 1} l 1 ${height - 1} m ${width - 1} 1 l S\n` : "";
      dictSet(normal, name, doc.cos.allocateObject(cosStream(new TextEncoder().encode(border + mark), {
        memory: doc.cos.memory, dict: cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"),
          BBox: cosArray([0, 0, width, height].map(n => cosNumber(n))), Resources: cosDict({}) }),
      })));
    }
    dictSet(field, "AP", cosDict({ N: normal }));
  } else {
    dictSet(field, "V", cosString(control.value));
    dictSet(field, "DA", cosString(`/Helv ${control.fontSize * zoom} Tf 0 g`));
    dictSet(field, "BS", cosDict({ S: cosName("I") }));
    if (control.maxLength !== undefined) dictSet(field, "MaxLen", cosNumber(control.maxLength));
  }
  const ref = doc.cos.allocateObject(field);
  doc.cos.resolveArray(dictGet(form, "Fields"))!.items.push(ref);
  let annotations = doc.cos.resolveArray(dictGet(page.dict, "Annots"));
  if (!annotations) { annotations = cosArray([]); dictSet(page.dict, "Annots", annotations); }
  annotations.items.push(ref);
}
