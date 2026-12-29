import assert from "node:assert/strict";
import test from "node:test";
import { Pattern } from "./text/regex.js";
import { createBoundedRegexProvider } from "./execution/bounded-provider.js";
import { RegexExecutor } from "./execution/portable.js";

// Single-scalar folds and controls checked against Rust regex 1.12.3 and rg 16.
const cases: [string, string, boolean][] = [];
for (const [member, equivalents, unrelated] of [
  ["K", "kKK", "é"],
  ["ſ", "sSſ", "é"],
  ["ẞ", "ßẞ", "s"],
  ["ς", "σΣς", "é"],
  ["Ω", "ωΩΩ", ""],
  ["ϑ", "θΘϑ", ""],
] as const) {
  for (const input of equivalents + unrelated) {
    cases.push(
      [`(?i)[${member}]`, input, equivalents.includes(input)],
      [`(?i)${member}`, input, equivalents.includes(input)],
      [`[${member}]`, input, input === member],
    );
  }
}
cases.push(
  [String.raw`(?i)[\x{212A}]`, "K", true],
  [String.raw`(?i)[\u017F]`, "S", true],
  [String.raw`(?i)[\U00001E9E]`, "ß", true],
  ["(?i)[KſẞςΩϑ]", "Θ", true],
  ["(?i)[KſẞςΩϑ]", "é", false],
  ["(?i)[^K]", "k", false],
  ["(?i)[^ẞ]", "ß", false],
  ["(?i)[^ϑ]", "θ", false],
  ["(?i)[^K]", "é", true],
  ["(?i)[K-Å]", "Å", true],
  ["(?i)[K-Å]", "Z", false],
  ["(?i)[a-z]", "K", true],
  ["(?i)[A-Z]", "ſ", true],
  ["(?i)[i]", "ı", false],
  ["(?i)[ı]", "I", false],
  ["(?i)[İ]", "i", false],
  ["(?i)[ẞ]", "ss", false],
  ["(?i-u)[k]", "K", true],
  ["(?i-u)[k]", "K", false],
  ["(?i-u)[s]", "ſ", false],
);

// Ranges must include every simple-fold equivalent, in both directions.
for (const equivalents of ["kKK", "sSſ", "ωΩΩ", "åÅÅ", "ßẞ", "θΘϑϴ", "σΣς", "Ǆǅǆ", "𐐀𐐨"]) {
  for (const member of equivalents) {
    for (const input of equivalents + "!") {
      cases.push(
        [`(?i)[${member}-${member}]`, input, equivalents.includes(input)],
        [`(?i)[^${member}-${member}]`, input, !equivalents.includes(input)],
        [`[${member}-${member}]`, input, input === member],
      );
    }
  }
}
for (const input of "kKKsSſ") {
  cases.push(
    ["(?i)[A-Z]", input, true],
    ["(?i)[[:upper:]]", input, true],
    ["(?i)[[:^upper:]]", input, false],
    ["(?i)[^[:upper:]]", input, false],
    ["(?i)[a-z&&A-Z]", input, true],
    ["(?i)[a-z--A-Z]", input, false],
    ["(?i)[a-z~~A-Z]", input, false],
    ["(?i)[[A-Z]&&[:lower:]]", input, true],
    ["(?i-u)[A-Z]", input, input !== "K" && input !== "ſ"],
    ["(?i-u)[[:upper:]]", input, input !== "K" && input !== "ſ"],
  );
}
cases.push(
  ["(?i)[I-I]", "ı", false],
  ["(?i)[i-i]", "İ", false],
  ["(?i)[ẞ-ẞ]", "ss", false],
  [String.raw`(?i)[\x{212A}-\x{212B}]`, "K", true],
  [String.raw`(?i)[\x{5B}-\x{5D}]`, "\\", true],
);

for (const [source, input, expected] of cases) {
  test(`Rust bracket folding ${source} on ${JSON.stringify(input)}`, async () => {
    const pattern = new Pattern(source, true, false, "rust-regex");
    const match = await pattern.find(input, { maxBufferBytes: 65536, step() {}, checkpoint() {} });
    assert.deepEqual(match && { groups: Array.from(match.groups), start: match.start, end: match.end },
      expected ? { groups: [input], start: 0, end: input.length } : undefined);
  });

  for (const externalFlag of [false, true]) {
    test(`bounded rg bracket folding (${externalFlag ? "case option" : "inline"}) ${source} on ${JSON.stringify(input)}`, async context => {
      const executor = new RegexExecutor(createBoundedRegexProvider());
      const session = executor.open(new AbortController().signal);
      context.after(async () => { await session.close(); await executor.close(); });
      const pattern = externalFlag ? source.replace("(?i)", "").replace("(?i-u)", "(?-u)") : source;
      const result = session.run({
        kind: "rg", patterns: [pattern], fixed: false,
        case: externalFlag && source.startsWith("(?i") ? "insensitive" : "sensitive",
        whole: false, word: false, nullData: false,
      }, [{ bytes: new TextEncoder().encode(input), all: false, terminated: true }]);
      if (externalFlag && source.startsWith("(?i)") && !source.includes("[")) {
        await assert.rejects(result, /rg case folding supports ASCII patterns only/);
      } else {
        assert.deepEqual(await result, [expected ? [{ start: 0, end: new TextEncoder().encode(input).length }] : []]);
      }
    });
  }
}

for (const externalFlag of [false, true]) {
  test(`Rust range folding selects the first label (${externalFlag ? "case option" : "inline"})`, async context => {
    const input = "😀 K-42 K-7";
    const source = String.raw`([A-Z]+)-(\d+)`;
    const pattern = new Pattern(externalFlag ? source : "(?i)" + source, true, externalFlag, "rust-regex");
    const match = await pattern.find(input, { maxBufferBytes: 65536, step() {}, checkpoint() {} });
    assert.deepEqual(match && { groups: Array.from(match.groups), start: match.start, end: match.end },
      { groups: ["K-42", "K", "42"], start: 3, end: 7 });

    const executor = new RegexExecutor(createBoundedRegexProvider());
    const session = executor.open(new AbortController().signal);
    context.after(async () => { await session.close(); await executor.close(); });
    assert.deepEqual(await session.run({
      kind: "rg", patterns: [externalFlag ? source : "(?i)" + source], fixed: false,
      case: externalFlag ? "insensitive" : "sensitive", whole: false, word: false, nullData: false,
    }, [{ bytes: new TextEncoder().encode(input), all: false, terminated: true }]), [[{ start: 5, end: 11 }]]);
  });
}
