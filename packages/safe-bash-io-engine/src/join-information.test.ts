import assert from "node:assert/strict";
import { test } from "node:test";
import { gnuInformationSync } from "./gnu-information.js";

for (const information of ["--help", "--version", "--hel", "--v"]) {
 test(`join defers value validation before ${information} to its parser`, () => {
  const expected = gnuInformationSync("join", [information]);
  assert.ok(expected);
  for (const args of [["-1", "bad"], ["-20"], ["-ij2"], ["-t:"], ["-a1"], ["-v0"], ["-e", "text"], ["-o0"], ["-j1", "bad"]]) {
   assert.equal(gnuInformationSync("join", [...args, information]), undefined);
   assert.equal(gnuInformationSync("join", [information, ...args]), expected);
  }
  assert.equal(gnuInformationSync("join", ["--header", "-iz", information]), expected);
 });
}
