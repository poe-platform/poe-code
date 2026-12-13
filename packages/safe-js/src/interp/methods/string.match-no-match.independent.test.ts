import { createHash } from "node:crypto";
import { assert, describe, expect, it } from "vitest";
import { run } from "../../run.js";
import { Budget } from "../budget.js";
import { createSandboxRegex } from "../values.js";
import { callStringMethod } from "./string.js";

const originalWorkflow = String.raw`const match = 'plain'.match(/\d+/g);
return { isNull: match === null, value: match };
`;

const flagCombinations = ["g", "i", "m", "s"].reduce<string[]>(
  (combinations, flag) => [...combinations, ...combinations.map((flags) => flags + flag)],
  [""]
);

// Recorded with Node.js 26.15.0; unrelated flags share the same observable result.
const noMatch = {
  isNull: true, truthy: false, branch: "no match", values: null, length: null, fallbackFirst: "missing"
};

describe("independent STR-02 no-match validation", () => {
  it("preserves the complete unchanged original source and native null result", async () => {
    expect(createHash("sha256").update(originalWorkflow).digest("hex")).toBe(
      "5d7008596bfe91cbdf97d7486c854bd6f59b25a2edb131131aadb0032d505e3b"
    );
    const expected = { isNull: true, value: null };
    const actual = await run(originalWorkflow, {
      modules: {},
      budget: new Budget({ maxSteps: 5_000 })
    });
    assert(actual.ok);
    expect(structuredClone(actual.returnValue)).toStrictEqual(expected);
  });

  it.each(
    [
      { input: "plain", pattern: "\\d+", flags: flagCombinations,
        match: null,
        expected: noMatch },
      { input: "", pattern: "\\d+", flags: ["", "g"],
        match: null,
        expected: noMatch },
      { input: "plain\ntext", pattern: "^z+$", flags: ["", "g", "m", "gm"],
        match: null,
        expected: noMatch },
      { input: "aA", pattern: "(a)", flags: ["", "i"],
        match: Object.assign(["a", "a"], { index: 0, input: "aA", groups: undefined }),
        expected: { isNull: false, truthy: true, branch: "matched", values: ["a", "a"], length: 2, fallbackFirst: "a" } },
      { input: "aA", pattern: "(a)", flags: ["g"],
        match: ["a"],
        expected: { isNull: false, truthy: true, branch: "matched", values: ["a"], length: 1, fallbackFirst: "a" } },
      { input: "aA", pattern: "(a)", flags: ["gi"],
        match: ["a", "A"],
        expected: { isNull: false, truthy: true, branch: "matched", values: ["a", "A"], length: 2, fallbackFirst: "a" } },
      { input: "A", pattern: "(a)", flags: ["", "g"],
        match: null,
        expected: noMatch },
      { input: "A", pattern: "(a)", flags: ["i"],
        match: Object.assign(["A", "A"], { index: 0, input: "A", groups: undefined }),
        expected: { isNull: false, truthy: true, branch: "matched", values: ["A", "A"], length: 2, fallbackFirst: "A" } },
      { input: "A", pattern: "(a)", flags: ["gi"],
        match: ["A"],
        expected: { isNull: false, truthy: true, branch: "matched", values: ["A"], length: 1, fallbackFirst: "A" } },
      { input: "x\na", pattern: "^a", flags: ["", "g"],
        match: null,
        expected: noMatch },
      { input: "x\na", pattern: "^a", flags: ["m"],
        match: Object.assign(["a"], { index: 2, input: "x\na", groups: undefined }),
        expected: { isNull: false, truthy: true, branch: "matched", values: ["a"], length: 1, fallbackFirst: "a" } },
      { input: "x\na", pattern: "^a", flags: ["gm"],
        match: ["a"],
        expected: { isNull: false, truthy: true, branch: "matched", values: ["a"], length: 1, fallbackFirst: "a" } },
      { input: "a\nb", pattern: "a.b", flags: ["", "g"],
        match: null,
        expected: noMatch },
      { input: "a\nb", pattern: "a.b", flags: ["s"],
        match: Object.assign(["a\nb"], { index: 0, input: "a\nb", groups: undefined }),
        expected: { isNull: false, truthy: true, branch: "matched", values: ["a\nb"], length: 1, fallbackFirst: "a\nb" } },
      { input: "a\nb", pattern: "a.b", flags: ["gs"],
        match: ["a\nb"],
        expected: { isNull: false, truthy: true, branch: "matched", values: ["a\nb"], length: 1, fallbackFirst: "a\nb" } },
      { input: "", pattern: "(?:)", flags: [""],
        match: Object.assign([""], { index: 0, input: "", groups: undefined }),
        expected: { isNull: false, truthy: true, branch: "matched", values: [""], length: 1, fallbackFirst: "" } },
      { input: "", pattern: "(?:)", flags: ["g"],
        match: [""],
        expected: { isNull: false, truthy: true, branch: "matched", values: [""], length: 1, fallbackFirst: "" } },
      { input: "ab", pattern: "(?:)", flags: [""],
        match: Object.assign([""], { index: 0, input: "ab", groups: undefined }),
        expected: { isNull: false, truthy: true, branch: "matched", values: [""], length: 1, fallbackFirst: "" } },
      { input: "ab", pattern: "(?:)", flags: ["g"],
        match: ["", "", ""],
        expected: { isNull: false, truthy: true, branch: "matched", values: ["", "", ""], length: 3, fallbackFirst: "" } }
    ].flatMap(({ flags, ...testCase }) => flags.map(flags => ({ ...testCase, flags })))
  )(
    "matches recorded nullable results for /$pattern/$flags on '$input'",
    async ({ flags, input, pattern, match, expected }) => {
      const direct = await callStringMethod(
        input,
        "match",
        [createSandboxRegex(pattern, flags)],
        new Budget({ maxSteps: 5_000 })
      );
      expect(direct).toEqual(match);
      const source = `
      const matches = ${JSON.stringify(input)}.match(new RegExp(${JSON.stringify(pattern)}, ${JSON.stringify(flags)}));
      const fallback = matches || ["missing"];
      return {
        isNull: matches === null,
        truthy: !!matches,
        branch: matches === null ? "no match" : "matched",
        values: matches === null ? null : [...matches],
        length: matches === null ? null : matches.length,
        fallbackFirst: fallback[0]
      };
    `;
      const actual = await run(source, { modules: {}, budget: new Budget({ maxSteps: 5_000 }) });
      assert(actual.ok);
      expect(structuredClone(actual.returnValue)).toStrictEqual(expected);
    }
  );

  it.each(["plain", ""].flatMap(input => [
    { flags: "", input, expected: {
      all: undefined, allError: "TypeError", searched: -1, executed: null, tested: false,
      replaced: input, split: [input]
    } },
    { flags: "g", input, expected: {
      all: [], allError: undefined, searched: -1, executed: null, tested: false,
      replaced: input, replacedAll: input, split: [input]
    } }
  ]))(
    "preserves neighboring no-match operations with /\\d+/$flags on '$input'",
    async ({ flags, input, expected }) => {
      const source = `
      const input = ${JSON.stringify(input)};
      const regex = new RegExp("\\\\d+", ${JSON.stringify(flags)});
      let all;
      let allError;
      try { all = [...input.matchAll(regex)]; } catch (error) { allError = error.name; }
      return {
        all, allError,
        searched: input.search(regex),
        executed: regex.exec(input),
        tested: regex.test(input),
        replaced: input.replace(regex, "X"),
        ${flags.includes("g") ? 'replacedAll: input.replaceAll(regex, "X"),' : ""}
        split: input.split(regex)
      };
    `;
      const actual = await run(source, { modules: {}, budget: new Budget({ maxSteps: 5_000 }) });
      assert(actual.ok);
      expect(structuredClone(actual.returnValue)).toStrictEqual(expected);
    }
  );

  it("preserves repeated null/success/null results with global matches", async () => {
    const source = `
      const regex = new RegExp("\\\\d+", "g");
      return ["plain", "a1", "plain", "", "b22", "plain"].map(input => input.match(regex));
    `;
    const expected = [null, ["1"], null, null, ["22"], null];
    const actual = await run(source, { modules: {}, budget: new Budget({ maxSteps: 5_000 }) });
    assert(actual.ok);
    expect(structuredClone(actual.returnValue)).toStrictEqual(expected);
  });

  it.each(["plain", ""])("preserves supported literal-string controls for %j", async (input) => {
    const source = `
      const input = ${JSON.stringify(input)};
      return {
        replaced: input.replace("z", "X"), replacedAll: input.replaceAll("z", "X"),
        split: input.split("z"), included: input.includes("z"), index: input.indexOf("z")
      };
    `;
    const expected = {
      replaced: input, replacedAll: input, split: [input], included: false, index: -1
    };
    const actual = await run(source, { modules: {}, budget: new Budget({ maxSteps: 5_000 }) });
    assert(actual.ok);
    expect(structuredClone(actual.returnValue)).toStrictEqual(expected);
  });

  it.each(["y", "gy"])("does not search ahead with sticky %s flags", async (flags) => {
    await expect(
      run(`return 'ba'.match(new RegExp("a", ${JSON.stringify(flags)}));`, { modules: {} })
    ).resolves.toMatchObject({ ok: true, returnValue: null });
  });
});
