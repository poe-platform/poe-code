import { assert, describe, expect, it } from "vitest";
import { run } from "../../run.js";

const operations = [
  { method: "exec", flags: "" },
  { method: "exec", flags: "g" },
  { method: "match", flags: "" },
  { method: "matchAll", flags: "g" }
];
// Recorded with Node 26.15.0; retain each distinct match list from the i/m/s combinations.
const fixtures = [
  { pattern: "(a)?(b)()", input: "🧪b ab Ab", flags: "", matches: [
    { index: 2, values: ["b", undefined, "b", ""] },
    { index: 4, values: ["ab", "a", "b", ""] },
    { index: 8, values: ["b", undefined, "b", ""] }
  ] },
  { pattern: "(a)?(b)()", input: "🧪b ab Ab", flags: "i", matches: [
    { index: 2, values: ["b", undefined, "b", ""] },
    { index: 4, values: ["ab", "a", "b", ""] },
    { index: 7, values: ["Ab", "A", "b", ""] }
  ] },
  { pattern: "(a)(b)(c)(d)(e)(f)(g)(h)(i)(j)(k)(l)", input: "zabcdefghijkl", flags: "", matches: [
    { index: 1, values: ["abcdefghijkl", "a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l"] }
  ] },
  { pattern: "(?:)", input: "🧪a", flags: "", matches: [
    { index: 0, values: [""] }, { index: 1, values: [""] }, { index: 2, values: [""] }, { index: 3, values: [""] }
  ] },
  { pattern: "^(a.)", input: "aX\nA\nab", flags: "", matches: [
    { index: 0, values: ["aX", "aX"] }
  ] },
  { pattern: "^(a.)", input: "aX\nA\nab", flags: "m", matches: [
    { index: 0, values: ["aX", "aX"] }, { index: 5, values: ["ab", "ab"] }
  ] },
  { pattern: "^(a.)", input: "aX\nA\nab", flags: "ims", matches: [
    { index: 0, values: ["aX", "aX"] }, { index: 3, values: ["A\n", "A\n"] }, { index: 5, values: ["ab", "ab"] }
  ] }
];

function expression(method: string): string {
  if (method === "exec") return "[regex.exec(input)]";
  if (method === "match") return "[input.match(regex)]";
  return "[...input.matchAll(regex)]";
}

describe("independent regex metadata ordering", () => {
  it.each(
    fixtures.flatMap((fixture) => operations.map((operation) => ({ ...fixture, ...operation, flags: operation.flags + fixture.flags })))
  )(
    "$method /$pattern/$flags preserves native keys, numeric indices and own undefined",
    async ({ pattern, input, method, flags, matches }) => {
      const setup = `
        const input = ${JSON.stringify(input)};
        const regex = new RegExp(${JSON.stringify(pattern)}, ${JSON.stringify(flags)});
        const matches = ${expression(method)};
      `;
      const source = `${setup} return matches;`;
      const expected = (method === "matchAll" ? matches : matches.slice(0, 1))
        .map(({ index, values }) => Object.assign([...values], { index, input, groups: undefined }));
      expect(expected.length).toBeGreaterThan(0);
      const actual = await run(source);
      assert(actual.ok);
      assert(Array.isArray(actual.returnValue));
      expect(actual.returnValue.length).toBe(expected.length);
      for (const [position, recorded] of expected.entries()) {
        const match = actual.returnValue[position];
        assert(Array.isArray(match));
        const keys = [
          ...Array.from({ length: recorded.length }, (_, index) => String(index)),
          "index",
          "input",
          "groups"
        ];
        expect(Object.keys(match)).toStrictEqual(keys);
        expect(Reflect.ownKeys(match)).toStrictEqual(Reflect.ownKeys(recorded));
        expect(Object.entries(match)).toStrictEqual(Object.entries(recorded));
        expect(match.length).toBe(recorded.length);
        expect(Object.hasOwn(match, "groups")).toBe(true);
        expect(Object.getOwnPropertyDescriptor(match, "groups")?.value).toBeUndefined();
        for (let index = 0; index < recorded.length; index += 1) {
          expect(Object.hasOwn(match, index)).toBe(true);
          expect(match[index]).toBe(recorded[index]);
        }
      }

      const reflectionSource = `${setup}
        return matches.map(match => ({
          keys: Object.keys(match),
          entries: Object.entries(match),
          values: Object.values(match),
          ownIndex: Object.hasOwn(match, "index"),
          ownInput: Object.hasOwn(match, "input"),
          ownGroups: Object.hasOwn(match, "groups"),
          elements: [...match]
        }));
      `;
      const expectedReflection = expected.map(match => ({
        keys: Object.keys(match), entries: Object.entries(match), values: Object.values(match),
        ownIndex: true, ownInput: true, ownGroups: true, elements: [...match]
      }));
      const reflected = await run(reflectionSource);
      assert(reflected.ok);
      expect(structuredClone(reflected.returnValue)).toStrictEqual(expectedReflection);
    }
  );

  it.each(operations)("$method /z/$flags produces no match metadata", async ({ method, flags }) => {
    const source = `
      const input = "ab";
      const regex = new RegExp("z", ${JSON.stringify(flags)});
      return ${expression(method)};
    `;
    const expected = method === "matchAll" ? [] : [null];
    const actual = await run(source);
    assert(actual.ok);
    expect(actual.returnValue).toStrictEqual(expected);
  });

  it.each([
    { flags: "g", values: ["a", "a"] },
    { flags: "gi", values: ["a", "A", "a"] }
  ])("global match /a/$flags keeps only numeric collection keys", async ({ flags, values }) => {
    const source = `
      const matches = "aAa".match(new RegExp("a", ${JSON.stringify(flags)}));
      return {
        keys: Object.keys(matches),
        entries: Object.entries(matches),
        ownIndex: Object.hasOwn(matches, "index"),
        ownInput: Object.hasOwn(matches, "input"),
        ownGroups: Object.hasOwn(matches, "groups")
      };
    `;
    const expected = {
      keys: values.map((_, index) => String(index)),
      entries: values.map((value, index) => [String(index), value]),
      ownIndex: false, ownInput: false, ownGroups: false
    };
    const actual = await run(source);
    assert(actual.ok);
    expect(structuredClone(actual.returnValue)).toStrictEqual(expected);
  });

  it("distinguishes an own undefined capture and groups from a hole and an empty capture", async () => {
    const source = `
      const match = /(a)?(b)()/.exec("b");
      const hole = new Array(1);
      return {
        optional: [Object.hasOwn(match, "1"), match[1]],
        empty: [Object.hasOwn(match, "3"), match[3]],
        groups: [Object.hasOwn(match, "groups"), Object.values(match).slice(-1)[0]],
        hole: [Object.hasOwn(hole, "0"), hole[0]]
      };
    `;
    const expected = {
      optional: [true, undefined],
      empty: [true, ""],
      groups: [true, undefined],
      hole: [false, undefined]
    };
    const actual = await run(source);
    assert(actual.ok);
    expect(structuredClone(actual.returnValue)).toStrictEqual(expected);
  });
});
