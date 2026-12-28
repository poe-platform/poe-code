import { expect, it } from "vitest";
import { readFileSync } from "node:fs";

it.each(["Brotli", "SHAPING", "Liberation", "DejaVu", "NotoSansSC", "JetBrainsMono", "Unicode", "Python"])(
  "ships the %s notice with the document converter artifact", name => {
    const notice = readFileSync(new URL(`../packages/document-converter-rust/dist/LICENSE.${name}`, import.meta.url), "utf8");
    expect(notice.trim().length).toBeGreaterThan(0);
  }
);
