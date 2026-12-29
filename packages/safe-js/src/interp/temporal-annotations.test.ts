import { expect, it } from "vitest";
import { run } from "../run.js";
import { Budget } from "./budget.js";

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

it.each([...strings, ["ZonedDateTime", "2000-01-01T00:00Z[UTC]"]] as const)(
  "accepts arbitrarily many noncritical annotations for %s", async (type, value) => {
    const result = await run(`const text = ${JSON.stringify(value)};
      return [9, 10, 16].map(count => Temporal.${type}.from(text + "[x=y]".repeat(count))
        .equals(Temporal.${type}.from(text)));`);
    expect(result).toMatchObject({ok: true, returnValue: [true, true, true]});
  }
);

it.each(["2000-01-01", "2000-01-01T00:00Z[UTC]"])("accepts many relativeTo annotations in %s", async value => {
  const result = await run(`const relativeTo = ${JSON.stringify(value)} + "[x=y]".repeat(16);
    const duration = Temporal.Duration.from({days: 1});
    return [duration.total({unit: "hours", relativeTo}), duration.round({smallestUnit: "hours", relativeTo}).toString()];`);
  expect(result).toMatchObject({ok: true, returnValue: [24, "P1D"]});
});

it.each([...strings, ["ZonedDateTime", "2000-01-01T00:00Z[UTC]"]] as const)(
  "validates the entire annotation sequence for %s", async (type, value) => {
    const result = await run(`const text = ${JSON.stringify(value)} + "[x=y]".repeat(16);
      const valid = Temporal.${type}.from(text + "[u-ca=iso8601][u-ca=unknown]")
        .equals(Temporal.${type}.from(${JSON.stringify(value)}));
      const errors = ["[!x=y]", "[x=]", "[u-ca=iso8601][!u-ca=iso8601]", "[!u-ca=iso8601][u-ca=iso8601]", "[UTC]"]
        .map(tail => { try { Temporal.${type}.from(text + tail); return "accepted"; } catch (e) { return e.name; } });
      return [valid, ...errors];`);
    expect(result).toMatchObject({ok: true, returnValue: [true, ...Array(5).fill("RangeError")]});
  }
);

it.each([
  ["PlainDate", "+002000-01-01"],
  ["PlainDateTime", "+002000-01-01T00:00"],
  ["PlainMonthDay", "+002000-01-01"],
  ["PlainYearMonth", "+002000-01-01"],
  ["ZonedDateTime", "+002000-01-01T00:00Z[UTC]"]
])("preserves expanded dates and option ordering for %s", async (type, value) => {
  const result = await run(`const text = ${JSON.stringify(value)} + "[x=y]".repeat(16);
    const events = [];
    const options = {get overflow() { events.push("overflow"); return "reject"; }};
    const same = Temporal.${type}.from(text + "[u-ca=gregory]", options)
      .equals(Temporal.${type}.from(${JSON.stringify(value)} + "[u-ca=gregory]"));
    try { Temporal.${type}.from(text + "[!x=y]", options); } catch (e) { events.push(e.name); }
    return [same, events];`);
  expect(result).toMatchObject({ok: true, returnValue: [true, ["overflow", "RangeError"]]});
});

it.each([...strings, ["ZonedDateTime", "2000-01-01T00:00Z"]] as const)(
  "does not enlarge short zone annotations under string budgets for %s", async (type, value) => {
    for (const annotation of ["[+01]", "[+0100]", "[!+01]"]) {
      const text = value + annotation;
      expect(await run(`return Temporal.${type}.from(text) instanceof Temporal.${type};`, {
        bindings: {text}, budget: new Budget({stringLength: text.length})
      })).toMatchObject({ok: true, returnValue: true});
    }
  }
);

it("does not enlarge relativeTo zone annotations under string budgets", async () => {
  const text = "2000-01-01[+01]";
  expect(await run(`return Temporal.Duration.from({days:1}).total({unit:"hours", relativeTo:text});`, {
    bindings: {text}, budget: new Budget({stringLength: text.length})
  })).toMatchObject({ok: true, returnValue: 24});
});
