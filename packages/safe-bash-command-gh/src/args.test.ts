import assert from "node:assert/strict";
import { test } from "node:test";
import { getBoolFlag, parseCommandArgs } from "./args.js";

test("explicit boolean values agree between short and long flags", () => {
  for (const value of ["true", "false", "1", "0"]) {
    for (const option of ["-w", "--allow-write"]) {
      const parsed = parseCommandArgs([`${option}=${value}`], [{ short: "w", long: "allow-write", type: "boolean" }]);
      assert.equal(getBoolFlag(parsed, "allow-write"), value === "true" || value === "1", `${option}=${value}`);
    }
  }
});
