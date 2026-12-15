import type { FormulaNode } from "@poe-code/spreadsheet-engine/formulas/ast";
import { formattingLocale } from "@poe-code/spreadsheet-engine/formatting/locale";

/** Keep Excel's numeric text and unpadded date coercion in OpenFormula. */
export function odfExcelTrig(node: Extract<FormulaNode, { kind: "call" }>, argument: FormulaNode, locale: string): FormulaNode {
  const span = { start: node.start, end: node.end };
  const call = (name: string, ...args: FormulaNode[]): FormulaNode => ({ ...span, kind: "call", name, spelling: name, args });
  const text = (value: string): FormulaNode => ({ ...span, kind: "literal", value: { kind: "string", value } });
  const number = (value: number): FormulaNode => ({ ...span, kind: "literal", value: { kind: "number", value } });
  const binary = (op: string, left: FormulaNode, right: FormulaNode): FormulaNode => ({ ...span, kind: "binary", op, left, right });
  const invalid: FormulaNode = { ...span, kind: "literal", value: { kind: "error", value: "#VALUE!" } };
  const profile = formattingLocale(locale), value = call("VALUE", argument);
  // NUMBERVALUE is only a classifier: VALUE retains numeric validation, including
  // rejecting empty text and embedded spaces. Strip currency/accounting markers
  // for classification; the original text still determines the signed value.
  let numericText = call("TRIM", argument);
  for (const marker of ["$", "(", ")", "%", profile.thousand]) numericText = call("SUBSTITUTE", numericText, text(marker), text(""));
  // Gnumeric's two-argument NUMBERVALUE also parses dates and clocks. A
  // percent suffix prevents that fallback without changing the original VALUE.
  const numeric = call("ISNUMBER", call("NUMBERVALUE", binary("&", numericText, text("%")), text(profile.decimal)));
  // Date text has three fields. Count separators before a time suffix so bare
  // clocks (including elapsed hours and AM/PM) cannot become numeric arguments.
  const prefix = call("LEFT", argument, binary("-", call("IFERROR", call("FIND", text(":"), argument),
    binary("+", call("LEN", argument), number(1))), number(1)));
  let joined = prefix;
  for (const separator of ["-", "/", ".", ",", " "]) joined = call("SUBSTITUTE", joined, text(separator), text(""));
  const date = binary(">=", binary("-", call("LEN", prefix), call("LEN", joined)), number(2));
  // Gnumeric rejects repeated spaces in named dates; normalize them only after
  // classification. The edge guards still reject padded date text.
  let temporal = call("IF", date, call("VALUE", call("TRIM", argument)), invalid);
  for (const edge of ["RIGHT", "LEFT"]) {
    const character = call(edge, argument, number(1));
    temporal = call("IF", call("EXACT", character, call("TRIM", call("CLEAN", character))), temporal, invalid);
  }
  let converted = call("IF", numeric, value, temporal);
  for (const [logical, name] of [[profile.falseText, "FALSE"], [profile.trueText, "TRUE"]])
    converted = call("IF", binary("=", argument, text(logical!)), call(name!), converted);
  return call(node.name.slice(6), call("IF", call("ISTEXT", argument), converted, argument));
}
