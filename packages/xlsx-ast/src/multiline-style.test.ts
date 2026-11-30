import { expect, it } from "vitest";
import { createXlsxXml } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { gnode } from "./xlsx-metadata.js";
import { createXlsxStyles } from "./xlsx-write-styles.js";

const context = { signal: new AbortController().signal, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };

it("gives explicit line breaks a separate wrapped style without changing shared styles", () => {
  const xml = createXlsxXml(context), styles = createXlsxStyles(xml.element, "2008", "urn:test", xml.charge);
  const style = { gnumeric: gnode("Style", { Fore: "ffff:0000:0000" }) };
  const plain = styles.register({ style, value: { kind: "string", value: "first second" } });
  const multiline = styles.register({ style, value: { kind: "string", value: "first\nsecond" } });
  expect(multiline).not.toBe(plain);
  expect(styles.register({ style, value: { kind: "string", value: "neighbor" } })).toBe(plain);
  expect(styles.serialize()).toContain('wrapText="1"');
});

it("preserves explicit XLSX no-wrap but translates ODS hard line breaks", () => {
  const xml = createXlsxXml(context), styles = createXlsxStyles(xml.element, "2008", "urn:test", xml.charge);
  const style = { gnumeric: gnode("Style", { WrapText: "0" }) };
  const value = { kind: "string" as const, value: "first\nsecond" };
  const nowrap = styles.register({ style, value });
  expect(styles.serialize()).not.toContain('wrapText="1"');
  expect(styles.register({ style: { ...style, odf: {} }, value })).not.toBe(nowrap);
  expect(styles.serialize()).toContain('wrapText="1"');
});
