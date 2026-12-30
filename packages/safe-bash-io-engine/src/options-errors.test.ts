import assert from "node:assert/strict";
import { test } from "node:test";
import { options, UsageError } from "./internal.js";

const long = { help: false, version: false, output: "o", other: "x" } as const;

for (const argument of ["--unknown", "-Q", "--o", "--help=x", "--output", "-o"]) {
  test(`option syntax errors remain fatal by default: ${argument}`, () => {
    assert.throws(() => options([argument], "xo:", long), UsageError);
  });
}

test("syntax error callbacks resume parsing and preserve short clusters and value positions", () => {
  const events: unknown[] = [];
  const parsed = options(["--unknown", "-Qxoattached", "--o", "--help=x", "--output", "--version", "--hel", "--bad"],
    "xo:", long, false, undefined,
    (key, index, offset) => events.push([key, index, offset]),
    (key, value) => {
      events.push([key, value]);
      if (key === "help") return false;
    }, error => events.push(error.message));
  assert.deepEqual(events, [
    "unrecognized option '--unknown'", "invalid option -- 'Q'", ["x", undefined],
    ["o", 1, 4], ["o", "attached"],
    "option '--o' is ambiguous; possibilities: '--output' '--other'",
    "option '--help' does not take an argument", ["o", 5, 0], ["o", "--version"], ["help", undefined],
  ]);
  assert.deepEqual([...parsed.flags], ["x", "o", "help"]);
  assert.deepEqual(parsed.values.get("o"), ["attached", "--version"]);
});

test("syntax error callbacks respect missing values and option boundaries", () => {
  for (const args of [["--unknown", "-o"], ["-Q", "--output"]]) {
    const errors: UsageError[] = [];
    const parsed = options(args, "o:", long, false, undefined, undefined, undefined, error => errors.push(error));
    assert.equal(errors.length, 2);
    assert.match(errors[1]!.message, /requires an argument/);
    assert.equal(parsed.flags.size, 0);
    assert.equal(parsed.values.size, 0);
  }
  for (const [args, stopAtOperand] of [[["--", "--unknown"], false], [["file", "--unknown"], true]] as const) {
    const parsed = options(args, "", {}, stopAtOperand, undefined, undefined, undefined, () => assert.fail("parsed an operand"));
    assert.equal(parsed.operands.at(-1), "--unknown");
  }
});

test("syntax error callbacks never swallow command validation failures", () => {
  for (const callback of ["value", "option"]) {
    const fatal = new UsageError("fatal validation");
    const fail = () => { throw fatal; };
    assert.throws(() => options(["-obad", "--help"], "o:", long, false, undefined,
      callback === "value" ? fail : undefined, callback === "option" ? fail : undefined,
      () => assert.fail("caught command validation")), error => error === fatal);
  }
});
