import { expect, it } from "vitest";
import { escapeHtmlXml } from "./html-text-stream.js";

it("omits forbidden XML 1.0 code points without losing valid whitespace or Unicode", () => {
  const controls = String.fromCodePoint(...Array.from({ length: 32 }, (_, i) => i));
  const valid = " é中😀\u007f\u0085\ud7ff\ue000\ufffd\u{10000}\u{10ffff}";
  expect(escapeHtmlXml(`${controls}\ud800X\udfff\ufffe\uffff${valid}&<>"'`))
    .toBe(`\t\n\rX${valid}&amp;&lt;&gt;&quot;'`);
});
