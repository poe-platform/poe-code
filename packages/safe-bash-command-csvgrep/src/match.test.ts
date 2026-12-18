import assert from "node:assert/strict";
import { test } from "node:test";
import { createMatcher, matchesRow, pythonRstrip } from "./match.js";
import { CsvBudget } from "safe-bash-csv-engine";
const budget = () => new CsvBudget({}, new AbortController().signal);
test("incomplete repetition fallback preserves search work and memory limits", () => {
  for (const limits of [{ work: 100 }, { retainedBytes: 1000 }]) {
    const b = new CsvBudget(limits, new AbortController().signal);
    const match = createMatcher({ regex: "a{1" }, new Set(), b)!;
    assert.throws(() => match("a".repeat(100)), { code: "LIMIT" });
  }
});

test("closing brackets are literals outside a character class", () => {
  // Python re.search controls: standalone, escaped, initial class member, and trailing literal.
  for (const [regex, text, expected] of [
    ["]", "]", true], ["]", "a", false], ["]", "", false],
    ["\\]", "a]b", true], ["\\]", "a", false],
    ["[]]", "]", true], ["[]]", "a", false],
    ["[^]]", "]", false], ["[^]]", "a", true],
    ["[a]", "a", true], ["[a]", "]", false],
    ["[a]]", "a]", true], ["[a]]", "a", false]
  ] as const) {
    assert.equal(createMatcher({ regex }, new Set(), budget())!(text), expected, regex);
  }
  for (const regex of ["[", "[a", "[]", "[^]"]) {
    assert.throws(() => createMatcher({ regex }, new Set(), budget()), {
      code: "REGEX", message: "unterminated character set"
    });
  }
});

test("literal closing brackets retain pattern, compilation and search budgets", () => {
  const b = budget();
  const match = createMatcher({ regex: "]" }, new Set(), b)!;
  assert.equal(b.accounting.patternBytes, 1);
  assert.equal(b.accounting.retainedBytes, 131);
  assert.equal(b.accounting.work, 2);
  assert.equal(match("a]"), true);
  assert.equal(b.accounting.retainedBytes, 211);
  assert.equal(b.accounting.work, 6);
  for (const limits of [{ patternBytes: 0 }, { retainedBytes: 130 }, { work: 1 }]) {
    assert.throws(() => createMatcher({ regex: "]" }, new Set(),
      new CsvBudget(limits, new AbortController().signal)), { code: "LIMIT" });
  }
  for (const limits of [{ retainedBytes: 210 }, { work: 5 }]) {
    const limited = new CsvBudget(limits, new AbortController().signal);
    const search = createMatcher({ regex: "]" }, new Set(), limited)!;
    assert.throws(() => search("a]"), { code: "LIMIT" });
  }
});

test("explicit Unicode flags preserve Python search categories and case behavior", () => {
  for (const [regex, text, expected] of [
    ["(?u)\\d", "١", true],
    ["(?u)\\d", "a", false],
    ["(?u)\\s", "\u001c", true],
    ["(?u)\\s", "\ufeff", false],
    ["(?ui)[a-z]", "İ", true],
    ["(?um)^a$", "z\na\nz", true],
    ["(?us).", "\n", true]
  ] as const) {
    assert.equal(createMatcher({ regex }, new Set(), budget())!(text), expected, regex);
  }
  for (const regex of ["(?au)\\d", "(?ua)\\d", "(?L)a"])
    assert.throws(() => createMatcher({ regex }, new Set(), budget()));
});
test("match-file presence wins over substring even for an empty path", () => {
  const b = budget();
  const match = createMatcher({ file: "", match: "a" }, new Set(["b"]), b)!;
  assert.equal(match("a"), false);
  assert.equal(match("b"), true);
  assert.equal(b.accounting.patternBytes, 0);
});
test("aggregate any/all then inversion; omitted empty patterns have vacuous aggregate", () => {
  for (const any of [false, true])
    for (const invert of [false, true]) {
      const b = budget(),
        m = createMatcher({ match: "a" }, new Set(), b);
      assert.equal(matchesRow(["a", "b"], [0, 1], m, any, invert, b), any !== invert);
      const empty = createMatcher({ match: "" }, new Set(), b);
      assert.equal(matchesRow(["a"], [0], empty, any, invert, b), !any !== invert);
    }
});
test("truthy regex wins file wins literal, short field is empty", () => {
  let b = budget();
  assert.equal(
    matchesRow(
      ["b"],
      [0],
      createMatcher({ regex: "^b$", file: "F", match: "a" }, new Set(["a"]), b),
      false,
      false,
      b
    ),
    true
  );
  b = budget();
  assert.equal(
    matchesRow(
      ["b"],
      [0],
      createMatcher({ regex: "", file: "F", match: "a" }, new Set(["b"]), b),
      false,
      false,
      b
    ),
    true
  );
  b = budget();
  assert.equal(
    matchesRow(["a"], [1], createMatcher({ regex: "^$" }, new Set(), b), false, false, b),
    true
  );
});
test("Python whitespace includes controls but excludes BOM", () => {
  assert.equal(pythonRstrip("a \t\u00a0\u001c"), "a");
  assert.equal(pythonRstrip("\ufeff"), "\ufeff");
});
test("explicit regex profile: search, Unicode digits, ASCII flags, final-LF and absolute anchors", () => {
  for (const [pattern, text, expected] of [
    ["abc", "zabc", true],
    ["\\d", "١", true],
    ["(?a)\\d", "١", false],
    ["^abc$", "abc\n", true],
    ["\\Aabc\\Z", "abc\n", false],
    ["(?m)^a$", "z\na\nz", true],
    ["(?i)[a-z]", "İ", true]
  ] as const) {
    const b = budget();
    assert.equal(
      matchesRow([text], [0], createMatcher({ regex: pattern }, new Set(), b), false, false, b),
      expected,
      pattern
    );
  }
  for (const pattern of ["(", "(?P<x>a)(?P=missing)"])
    assert.throws(() => createMatcher({ regex: pattern }, new Set(), budget()));
});
test("pattern and scanned-cell limits are checked even with no matches", () => {
  assert.throws(() =>
    createMatcher(
      { match: "ab" },
      new Set(),
      new CsvBudget({ patternBytes: 1 }, new AbortController().signal)
    )
  );
  const b = new CsvBudget({ scannedCells: 1 }, new AbortController().signal),
    m = createMatcher({ match: "a" }, new Set(), b);
  matchesRow(["b"], [0], m, false, false, b);
  assert.throws(() => matchesRow(["b"], [0], m, false, false, b));
});
test("Python Unicode, capture and flag patterns use the shared compiler", () => {
  for (const [regex, value, expected] of [
    ["(?i)é", "É", true], ["(?i)é", "e", false],
    ["(?i)[a-z]+", "abc", true], ["(?i)[a-z]+", "123", false],
    ["(?u:a)", "a", true], ["(?x)a # note\n b", "ab", true],
    [String.raw`^\w+$`, "é", true], [String.raw`^\w+$`, "!", false],
    ["^(?P<x>a+)(?P=x)$", "aaaa", true], ["^(?P<x>a+)(?P=x)$", "aaa", false]
  ] as const) assert.equal(createMatcher({ regex }, new Set(), budget())!(value), expected, regex);
});
test("complete groups work and malformed open group has Python release diagnostic", () => {
  assert.equal(createMatcher({ regex: "(a)" }, new Set(), budget())!("a"), true);
  assert.throws(() => createMatcher({ regex: "(" }, new Set(), budget()), {
    code: "REGEX",
    message: "missing ), unterminated subpattern at position 0"
  });
  const points = [
    9, 10, 11, 12, 13, 28, 29, 30, 31, 32, 0x85, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003,
    0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000
  ];
  for (const code of points) assert.equal(pythonRstrip("a" + String.fromCodePoint(code)), "a");
});
test("bounded-sequence-v1 flags, complements, classes and escaped literals have independent controls", () => {
  for (const [pattern, text, expected] of [
    ["(?i)[a-z]", "İ", true],
    ["(?i)[a-z]", "ı", true],
    ["(?i)[a-z]", "ſ", true],
    ["(?i)[a-z]", "K", true],
    ["(?ai)[a-z]", "İ", false],
    ["(?ai)[a-z]", "K", false],
    [".", "\n", false],
    ["(?s).", "\n", true],
    ["\\D", "١", false],
    ["\\D", "a", true],
    ["\\s", "\u001c", true],
    ["(?a)\\s", "\u001c", false],
    ["\\S", "\u00a0", false],
    ["[^a]", "b", true],
    ["[^a]", "a", false],
    ["\\.", ".", true],
    ["\\.", "a", false],
    ["😀", "x😀", true]
  ] as const) {
    const b = budget();
    assert.equal(
      matchesRow([text], [0], createMatcher({ regex: pattern }, new Set(), b), false, false, b),
      expected,
      pattern + text
    );
  }
});
for (const [regex, text] of [["(?i)[0-9]", "7"], ["(?i)[A-z]", "_"]] as const)
  test(`ignore-case range ${regex} matches ${text}`, () => {
    assert.equal(createMatcher({ regex }, new Set(), budget())!(text), true);
  });

test("ignore-case ranges preserve code-point intervals and Python ASCII case equivalents", () => {
  // Recorded Python re.search results; punctuation belongs to the original interval.
  for (const [regex, text, expected] of [
    ["(?i)[0-9]", "/", false], ["(?i)[0-9]", ":", false],
    ["(?i)[0-9]", "١", false], ["(?i)[0-9]", "a", false],
    ["(?i)[A-z]", "[", true], ["(?i)[A-z]", "`", true],
    ["(?i)[A-z]", "@", false], ["(?i)[A-z]", "{", false],
    ["(?i)[A-z]", "a", true], ["(?i)[A-z]", "Z", true],
    ["(?i)[@-C]", "@", true], ["(?i)[@-C]", "b", true],
    ["(?i)[@-C]", "`", false], ["(?i)[@-C]", "d", false],
    ["(?i)[0-Z]", "z", true], ["(?i)[0-Z]", "_", false],
    ["(?i)[Z-a]", "z", true], ["(?i)[Z-a]", "A", true],
    ["(?i)[Z-a]", "_", true], ["(?i)[Z-a]", "b", false],
    ["(?i)[^-a]", "B", true], ["(?i)[^0-9]", "7", false],
    ["(?i)[^A-z]", "_", false], ["(?i)[^A-z]", "{", true],
    ["(?i)[A-Z]", "İ", true], ["(?i)[A-z]", "ı", true],
    ["(?i)[0-Z]", "ſ", true], ["(?i)[A-z]", "K", true],
    ["(?ai)[A-z]", "İ", false], ["(?ai)[A-z]", "ı", false],
    ["(?ai)[A-z]", "ſ", false], ["(?ai)[A-z]", "K", false],
    ["[A-Z]", "a", false], ["[A-z]", "_", true]
  ] as const) {
    assert.equal(createMatcher({ regex }, new Set(), budget())!(text), expected,
      JSON.stringify([regex, text]));
  }
  for (const regex of ["(?i)[a-Z]", "(?i)[9-0]"])
    assert.throws(() => createMatcher({ regex }, new Set(), budget()), { code: "REGEX" });
});

test("ignore-case range width does not expand compiled state and each class test is charged", () => {
  const small = budget(), wide = budget();
  createMatcher({ regex: "(?i)[0-9]" }, new Set(), small);
  createMatcher({ regex: "(?i)[0-z]" }, new Set(), wide);
  assert.deepEqual(wide.accounting, small.accounting);

  const regex = "(?i)[0-9A-z]", b = budget();
  const match = createMatcher({ regex }, new Set(), b)!;
  const compileWork = b.accounting.work;
  const compileBytes = b.accounting.retainedBytes;
  assert.equal(match("7"), true);
  assert.equal(b.accounting.work - compileWork, 4); // cell, atom, both class tests
  for (const limits of [
    { patternBytes: regex.length - 1 },
    { retainedBytes: compileBytes - 1 },
    { work: b.accounting.work - 1 }
  ]) {
    assert.throws(() => createMatcher({ regex }, new Set(),
      new CsvBudget(limits, new AbortController().signal))!("7"), { code: "LIMIT" });
  }
});

test("regex fields are scanned without materializing a character array", () => {
  const text = "😀éa".repeat(1000);
  const match = createMatcher({ regex: "z$" }, new Set(), budget())!;
  const original = Array.from;
  Array.from = new Proxy(original, {
    apply(target, receiver, args) {
      assert.ok(args[0] !== text, "field must not be copied to a character array");
      return Reflect.apply(target, receiver, args);
    }
  });
  try {
    assert.equal(match(text), false);
  } finally {
    Array.from = original;
  }
});

test("sequence retries, atoms and anchors consume whole code points including lone surrogates", () => {
  for (const [regex, text, expected] of [
    ["^.$", "😀", true], ["^..$", "😀", false], ["😀a$", "é😀a", true],
    ["[😀-🙏]$", "x😁", true], ["[^😀]$", "😀", false],
    ["\\d$", "x𝟘", true], ["\\D$", "𝟘", false],
    [".$", "😀\n", true], [".\\Z", "😀\n", false],
    ["(?m)^😀$", "x\n😀\ny", true], ["\\A😀\\Z", "😀", true],
    ["$", "😀", true], ["^$", "", true], ["(?m)^$", "😀\n\nx", true],
    ["\ud83d", "😀", false], ["\ude00", "😀", false],
    ["^.$", "\ud83d", true], ["^.$", "\ude00", true],
    ["\ud83da", "😀\ud83da", true], ["\ude00$", "😀\ude00", true]
  ] as const) {
    assert.equal(createMatcher({ regex }, new Set(), budget())!(text), expected, JSON.stringify([regex, text]));
  }
});

test("Unicode scanning preserves exact work, retained charges and finite boundaries", () => {
  // Pattern and compilation cost four units; scanning costs four UTF-16 units and four atom tests.
  const limits = { work: 12, retainedBytes: 390 };
  const b = new CsvBudget(limits, new AbortController().signal);
  assert.equal(createMatcher({ regex: "z$" }, new Set(), b)!("😀az"), true);
  assert.equal(b.accounting.work, limits.work);
  assert.equal(b.accounting.retainedBytes, limits.retainedBytes);
  for (const key of ["work", "retainedBytes"] as const) {
    const limited = new CsvBudget({ ...limits, [key]: limits[key] - 1 }, new AbortController().signal);
    assert.throws(() => createMatcher({ regex: "z$" }, new Set(), limited)!("😀az"), { code: "LIMIT", message: `${key} limit exceeded` });
  }
});

test("regex scanning observes cancellation before scanning and between retries", () => {
  for (const abortAt of [1, 5]) {
    const controller = new AbortController();
    const reason = new Error("cancel regex scan");
    const b = new CsvBudget({}, controller.signal);
    const match = createMatcher({ regex: "z$" }, new Set(), b)!;
    const charge = b.charge.bind(b);
    let calls = 0;
    b.charge = (key, amount) => {
      if (++calls === abortAt) controller.abort(reason);
      charge(key, amount);
    };
    assert.throws(() => match("😀😀😀"), error => error === reason);
  }
});

test("shared Python captures preserve work, retained-memory and cancellation limits", () => {
  const regex = "^(a+)\\1$";
  for (const limits of [{ work: 100 }, { retainedBytes: 2000 }]) {
    const b = new CsvBudget(limits, new AbortController().signal);
    assert.throws(() => createMatcher({ regex }, new Set(), b)!("a".repeat(100)), { code: "LIMIT" });
  }
  const controller = new AbortController();
  const match = createMatcher({ regex }, new Set(), new CsvBudget({}, controller.signal))!;
  const reason = new Error("cancel shared regex");
  controller.abort(reason);
  assert.throws(() => match("aaaa"), error => error === reason);
});
