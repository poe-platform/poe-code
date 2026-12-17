import { expect, it } from "vitest";
import { converterLocale, exportLocale, localeCategory, runtimeEnvironment } from "./runtime.js";
import { defaultSsconvertLimits } from "../engine.js";
import { encodeText } from "../encoding/encode.js";
import { createFormattingCapability } from "../formatting/cell-text.js";
import { recalculateWorkbook } from "../formulas/evaluator.js";

// Injected UTF-8 locales must retain Unicode text and their numeric punctuation.
// Numeric punctuation: glibc localedata/locales/{de_DE,en_GB,pl_PL}.
it.each([
  ["C.UTF-8", "1,234.50", "1234.5"],
  ["en_US.UTF-8", "1,234.50", "1234.5"],
  ["de_DE.UTF-8", "1.234,50", "1234,5"],
  ["en_GB.UTF-8", "1,234.50", "1234.5"],
  ["pl_PL.UTF-8", "1\u202f234,50", "1234,5"]
])("converts and formats numbers under %s", async (locale, formatted, numericText) => {
  const environment = runtimeEnvironment({ env: { LANG: locale }, locale: "C", timezone: "UTC" });
  const context = { environment, limits: defaultSsconvertLimits, signal: new AbortController().signal, own() {} };
  expect(environment.locale).toBe(locale);
  expect(converterLocale(environment)).toBe(locale);
  expect(encodeText("Zoë Łódź 東京", "", false, context)).toEqual(new TextEncoder().encode("Zoë Łódź 東京"));
  expect(await createFormattingCapability().format({ kind: "number", value: 1234.5 }, "#,##0.00", context)).toBe(formatted);
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula: `=VALUE("${numericText}")`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 1234.5 });
});

it.each(["de_DE", "en_GB", "pl_PL"])("normalizes the %s UTF-8 alias and configured fallback", language => {
  const environment = { env: { LANG: `${language}.utf8` }, locale: "C", timezone: "UTC" };
  expect(runtimeEnvironment(environment).locale).toBe(`${language}.UTF-8`);
  expect(converterLocale({ ...environment, env: {}, locale: `${language}.utf8` })).toBe(`${language}.UTF-8`);
  expect(exportLocale(environment, `${language}.utf8`).locale).toBe(`${language}.UTF-8`);
});

it("resolves each injected category without changing the host or the caller", () => {
  const environment = { env: { LANG: "pl_PL.UTF-8", LC_NUMERIC: "de_DE.UTF-8", LC_CTYPE: "en_GB.UTF-8", TZ: "Europe/Warsaw" }, locale: "C", timezone: "UTC" };
  expect(runtimeEnvironment(environment)).toEqual({ ...environment, locale: "de_DE.UTF-8", timezone: "Europe/Warsaw" });
  expect(converterLocale(environment)).toBe("en_GB.UTF-8");
  expect(localeCategory(environment, "LC_TIME")).toBe("pl_PL.UTF-8");
  expect(runtimeEnvironment({ ...environment, env: { ...environment.env, LC_ALL: "C" } }).locale).toBe("C");
  expect(exportLocale(environment, "missing")).toBe(environment);
  expect(environment.locale).toBe("C");
});

it("preserves unsupported-locale refusals, cancellation, and encoded-byte limits", () => {
  const environment = { env: { LANG: "pl_PL.UTF-8" }, locale: "C", timezone: "UTC" };
  expect(() => runtimeEnvironment({ ...environment, env: { LANG: "missing.UTF-8" } })).toThrow("uncaptured runtime locale");
  const controller = new AbortController();
  const context = { environment, signal: controller.signal, own() {}, limits: { ...defaultSsconvertLimits, outputBytes: 2 } };
  expect(encodeText("ł", "", false, context)).toEqual(new Uint8Array([0xc5, 0x82]));
  expect(() => encodeText("łx", "", false, context)).toThrow("output bytes limit exceeded");
  const reason = new Error("cancelled");
  controller.abort(reason);
  expect(() => encodeText("ł", "", false, context)).toThrow(reason);
});
