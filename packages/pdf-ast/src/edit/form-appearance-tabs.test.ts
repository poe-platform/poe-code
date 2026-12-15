import { expect, it } from "vitest";
import { serializeFormAppearanceChunks, type FormAppearanceOptions } from "./form-appearance-chunks.js";

const content = (text: string, options: Partial<FormAppearanceOptions> = {}) => Buffer.concat([
  ...serializeFormAppearanceChunks(text, { width: 40, height: 70, fontSize: 12, ...options }),
]).toString("ascii");

it.each([
  {}, { alignment: 1 }, { alignment: 2 }, { fontSize: 0 },
  { multiline: true }, { multiline: true, alignment: 1 }, { multiline: true, alignment: 2 },
])("lays out tabs with no glyph or advance: %j", options => {
  expect(content("\tA\tB\t", options)).toBe(content("AB", options));
  expect(content("A\tB C\tD E\tF", options)).toBe(content("AB CD EF", options));
  expect(content("A\tB\r\nC\tD", options)).toBe(content("AB\r\nCD", options));
});

it("keeps tab positions in comb fields and masks tabs in password fields", () => {
  expect(content("A\tB", { comb: true, maxLength: 3 })).toContain("Tm () Tj");
  expect(content("A\tB", { password: true })).toBe(content("***", { password: true }));
});

it("does not pass tabs to font encoders or weaken unsupported-glyph validation", () => {
  expect(content("A\tB", {
    alignment: 1,
    encodeCharacter(character) { expect(character).not.toBe("\t"); return character.charCodeAt(0); },
    characterWidth(character) { expect(character).not.toBe("\t"); return 0.5; },
  })).toContain("(AB) Tj");
  expect(() => content("A\t漢")).toThrow("cannot encode");
});

it("checks cancellation while skipping a long tab-only appearance", () => {
  const controller = new AbortController();
  const text = new Proxy(new String("\t".repeat(10000)), { get(target, key) {
    if (key === "codePointAt") return (at: number) => {
      if (at === 5000) controller.abort(new Error("stop tabs"));
      return target.codePointAt(at);
    };
    const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
  } }) as unknown as string;
  expect(() => content(text, { signal: controller.signal })).toThrow("stop tabs");
});
