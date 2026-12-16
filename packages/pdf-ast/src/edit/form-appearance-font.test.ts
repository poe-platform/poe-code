import { expect, it } from "vitest";
import { cosArray, cosDict, cosName, cosNumber } from "../ast.js";
import { formAppearanceFontSteps } from "./form-appearance-font.js";
import { serializeFormAppearanceChunks } from "./form-appearance-chunks.js";

it.each([
  [cosName("WinAnsiEncoding"), "Zoë €", String.raw`Zo\353 \200`],
  [cosName("MacRomanEncoding"), "Zoë", String.raw`Zo\221`],
  [cosDict({ BaseEncoding: cosName("WinAnsiEncoding"), Differences: cosArray([cosNumber(40), cosName("edieresis"), cosName("Euro"), cosNumber(128), cosName(".notdef"), cosNumber(235), cosName(".notdef")]) }), "Zoë €", String.raw`Zo\( \)`],
])("uses the selected encoding and escapes mapped delimiter codes", (Encoding, text, expected) => {
  const steps = formAppearanceFontSteps(cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica"), Encoding }));
  let next = steps.next(); while (!next.done) next = steps.next(next.value);
  const bytes = Buffer.concat([...serializeFormAppearanceChunks(text, { width: 120, height: 20, ...next.value })]);
  expect(bytes.toString("ascii")).toContain(`(${expected}) Tj`);
  const encode = next.value!.encodeCharacter;
  expect(() => encode("漢")).toThrow("cannot encode");
});

it.each(["Type0", "Type3"])("delegates %s font encodings to the shared resolver", subtype => {
  const steps = formAppearanceFontSteps(cosDict({ Subtype: cosName(subtype) }));
  let next = steps.next(); while (!next.done) next = steps.next(next.value);
  expect(next.value).toBeUndefined();
});
