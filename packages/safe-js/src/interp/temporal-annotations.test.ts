import { expect, it } from "vitest";
import { run } from "../run.js";

const strings = [
  ["Instant", "2000-01-01T00:00Z"],
  ["PlainDate", "2000-01-01"],
  ["PlainDateTime", "2000-01-01T00:00"],
  ["PlainTime", "12:34"],
  ["PlainMonthDay", "01-01"],
  ["PlainYearMonth", "2000-01"]
] as const;

it.each(strings)("rejects malformed timezone annotations for %s", async (type, value) => {
  const result = await run(`return ${JSON.stringify(["[?]", "[0Zone]", "[Zone?]", "[Zone//Name]", "[Bad/IANA/00]"])}.map(annotation => {
    try { Temporal.${type}.from(${JSON.stringify(value)} + annotation); return "accepted"; }
    catch (error) { return error.name; }
  });`);
  expect(result).toMatchObject({ok: true, returnValue: Array(5).fill("RangeError")});
});

it.each(strings)("ignores syntactically valid timezone annotations for %s", async (type, value) => {
  const result = await run(`const text=${JSON.stringify(value)};
    return ["[Made_Up/Zone]", "[!Made_Up/Zone]", "[+01:00]", "[UTC][u-ca=iso8601]"]
      .map(annotation => Temporal.${type}.from(text + annotation).equals(Temporal.${type}.from(text)));`);
  expect(result).toMatchObject({ok: true, returnValue: [true, true, true, true]});
});
