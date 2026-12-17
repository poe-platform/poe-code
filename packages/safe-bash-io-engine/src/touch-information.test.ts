import assert from "node:assert/strict";
import { test } from "node:test";
import { gnuInformationSync } from "./gnu-information.js";

test("touch information recognizes ignored -f and the required --time value", () => {
  for (const option of ["--help", "--version"]) {
    const expected = gnuInformationSync("touch", [option]);
    assert.ok(expected);
    for (const preceding of [["-f"], ["-af"], ["--time=atime"], ["--time", "mtime"], ["-c"]]) {
      assert.equal(gnuInformationSync("touch", [...preceding, option]), expected);
    }
    for (const preceding of [["--time"], ["-r"], ["--"], ["--unknown"]]) {
      assert.equal(gnuInformationSync("touch", [...preceding, option]), undefined);
    }
  }
});
