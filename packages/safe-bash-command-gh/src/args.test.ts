import assert from "node:assert/strict";
import { test } from "node:test";
import { getBoolFlag, getIntFlag, parseCommandArgs } from "./args.js";

test("explicit boolean values agree between short and long flags", () => {
  for (const value of ["true", "false", "1", "0"]) {
    for (const option of ["-w", "--allow-write"]) {
      const parsed = parseCommandArgs([`${option}=${value}`], [{ short: "w", long: "allow-write", type: "boolean" }]);
      assert.equal(getBoolFlag(parsed, "allow-write"), value === "true" || value === "1", `${option}=${value}`);
    }
  }
});

// gh uses Go boolean spellings and decimal integer flag values.
test("boolean flags reject malformed values and accept explicit Go boolean spellings", () => {
  const schemas = [{ short: "d", long: "draft", type: "boolean" as const }];
  for (const value of ["garbage", "", "yes", "False "]) {
    for (const flag of ["--draft", "-d"]) {
      assert.throws(() => parseCommandArgs([`${flag}=${value}`], schemas), {
        message: `invalid value "${value}" for flag --draft: expected boolean`,
      });
    }
  }
  for (const value of ["1", "t", "T", "TRUE", "true", "True", "0", "f", "F", "FALSE", "false", "False"]) {
    assert.equal(getBoolFlag(parseCommandArgs([`--draft=${value}`], schemas), "draft"),
      ["1", "t", "T", "TRUE", "true", "True"].includes(value));
  }
});

test("integer flags require a complete non-negative decimal integer", () => {
  const parse = (value: string) => parseCommandArgs(["--limit", value], [{ long: "limit", type: "string" }]);
  for (const value of ["12garbage", "1.5", "1e2", "0x10", "", " 12", "12 ", "-1", "9007199254740993"]) {
    assert.throws(() => getIntFlag(parse(value), "limit", 30), {
      message: `invalid value "${value}" for flag --limit: expected non-negative integer`,
    });
  }
  for (const value of ["0", "12", "0012", "+12"]) assert.equal(getIntFlag(parse(value), "limit", 30), Number(value));
  assert.equal(getIntFlag(parseCommandArgs([]), "limit", 30), 30);
});

test("unknown long, short, clustered and invented negated flags are rejected", () => {
  const schemas = [{ short: "d", long: "draft", type: "boolean" as const }];
  for (const flag of ["--unknown", "--unknown=value", "-z", "-z=value", "-dz", "--no-draft"]) {
    assert.throws(() => parseCommandArgs([flag], schemas), (error: Error) => error.message.includes("unknown"));
  }
  const parsed = parseCommandArgs(["-d", "--", "--unknown"], schemas);
  assert.equal(getBoolFlag(parsed, "draft"), true);
  assert.deepEqual(parsed.passthrough, ["--unknown"]);
});
