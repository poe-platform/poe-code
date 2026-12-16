import assert from "node:assert/strict";
import test from "node:test";
import { gnuInformationSync } from "./gnu-information.js";

test("mktemp information accepts GNU prefixes and the short version alias in option order", () => {
  const version = "mktemp (safe-bash virtual implementation)\n";
  for (const args of [["--version"], ["--v"], ["-V"], ["-dV"], ["-Vx"], ["-t", "-V"], ["--dir", "--ver"], ["--su=.txt", "-V"], ["--tmp", "-V"]]) {
    assert.equal(gnuInformationSync("mktemp", args), version, args.join(" "));
  }
  assert.equal(gnuInformationSync("mktemp", ["--h"]), gnuInformationSync("mktemp", ["--help"]));
  for (const args of [["--d", "-V"], ["-xV"], ["-pV"], ["-p", "-V"], ["--su", "-V"], ["--", "-V"], ["--di=yes", "-V"], ["--v=yes", "-V"]]) {
    assert.equal(gnuInformationSync("mktemp", args), undefined, args.join(" "));
  }
  assert.equal(gnuInformationSync("sort", ["-V"]), undefined);
});
