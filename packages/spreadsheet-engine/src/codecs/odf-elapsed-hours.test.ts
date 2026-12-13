import { expect, it } from "vitest";
import { parseXml } from "@poe-code/safe-fs/xml";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { formatText } from "../formatting/number-format.js";
import { readOdfStyleDefinitions } from "./odf-read-styles.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: defaultSsconvertLimits, own() {}
};

it.each([
  { unit: "hours", width: "long", format: '[hh]":"mm":"ss.00', seconds: [0, 26130.25, 98130.25], text: ["00:00:00.00", "07:15:30.25", "27:15:30.25"] },
  { unit: "hours", width: "short", format: '[h]":"mm":"ss.00', seconds: [0, 26130.25, 98130.25], text: ["0:00:00.00", "7:15:30.25", "27:15:30.25"] },
  { unit: "minutes", width: "long", format: '[mm]":"ss.00', seconds: [0, 450.25, 98130.25], text: ["00:00.00", "07:30.25", "1635:30.25"] },
  { unit: "minutes", width: "short", format: '[m]":"ss.00', seconds: [0, 450.25, 98130.25], text: ["0:00.00", "7:30.25", "1635:30.25"] },
  { unit: "seconds", width: "long", format: '[ss].00', seconds: [0, 7.25, 98130.25], text: ["00.00", "07.25", "98130.25"] },
  { unit: "seconds", width: "short", format: '[s].00', seconds: [0, 7.25, 98130.25], text: ["0.00", "7.25", "98130.25"] }
])("preserves $width elapsed $unit and fractional seconds", ({ unit, width, format, seconds, text }) => {
  const fields = ["hours", "minutes", "seconds"];
  const body = fields.slice(fields.indexOf(unit)).map(field =>
    `<number:${field} number:style="${field === unit ? width : "long"}"${field === "seconds" ? ' number:decimal-places="2"' : ""}/>`
  ).join("<number:text>:</number:text>");
  const root = parseXml(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
    xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0">
    <office:automatic-styles><number:time-style style:name="elapsed" number:truncate-on-overflow="false">
    ${body}</number:time-style></office:automatic-styles></office:document-content>`);
  const imported = readOdfStyleDefinitions([root], () => {}).resolveFormat("elapsed");
  expect(imported).toBe(format);
  expect(seconds.map(value => formatText({ kind: "number", value: value / 86400 }, imported!, {
    context, book: {}, tick() {}
  }))).toEqual(text.map(value => ({ kind: "string", value })));
});
