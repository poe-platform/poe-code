import { expect, it } from "vitest";
import { formatText, type FormatHost } from "./number-format.js";
import { defaultSsconvertLimits } from "../engine.js";

const host: FormatHost = {
  book: {}, tick() {}, context: {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits
  }
};

it.each(["(?/?)", '"("?/?")"', "\\(?/?\\)"])("preserves fraction parentheses in %s", negative => {
  const pattern = `?/?;${negative};"zero"`;
  for (const [value, expected] of [[-0.125, "(1/8)"], [0.125, "1/8"], [0, "zero"]] as const) {
    expect(formatText({ kind: "number", value }, pattern, host)).toEqual({ kind: "string", value: expected });
  }
});

it("counts parentheses against the output budget", () => {
  expect(() => formatText({ kind: "number", value: -0.125 }, "?/?;(?/?)", {
    ...host, context: { ...host.context, limits: { ...defaultSsconvertLimits, outputBytes: 4 } }
  })).toThrow("text limit exceeded");
});

it("charges fraction formatting work", () => {
  let work = 0;
  expect(() => formatText({ kind: "number", value: -0.125 }, "?/?;(?/?)", {
    ...host, tick() { if (++work > 10) throw new Error("work limit"); }
  })).toThrow("work limit");
});
