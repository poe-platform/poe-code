import { portableEntries, conditionalExports } from "./workerd-package.fixture.js";
portableEntries(["@poe-code/safe-fs/fs/s3"], []);
conditionalExports("safe-fs");

import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
const root = new URL("../", import.meta.url);
// Package-level consumers must resolve shipped JavaScript, never development sources.
describe("safe-fs platform runtime imports", () => {
  for (const condition of ["workerd", "browser", "worker", "node"]) {
    it(`resolves compiled platform code under ${condition}`, () => {
      const result = execFileSync(process.execPath, [`--conditions=${condition}`, "--input-type=module", "-e",
        'console.log(import.meta.resolve("#safe-fs-platform"));'
      ], { cwd: new URL("packages/safe-fs/", root), encoding: "utf8" }).trim();
      const profile = condition === "node" ? "node" : "browser";
      expect(result).toBe(new URL(`packages/safe-fs/dist/platform/${profile}.js`, root).href);
    });
  }
});


import { readFileSync } from "node:fs";
function manifest(file: string) { return JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8")); }
function resolve(value: any, conditions: string[]): any {
  if (value === null || typeof value === "string") return value;
  for (const [key, target] of Object.entries(value ?? {})) {
    if (key === "default" || conditions.includes(key)) return resolve(target, conditions);
  }
}
it.each(["safe-fs"])("keeps the %s workspace root portable", name => {
  const entry = manifest("../packages/" + name + "/package.json").exports["."];
  expect(resolve(entry, ["workerd", "import"])).toBe(name === "safe-fs" ? "./dist/core.js" : "./dist/workerd.js");
  expect(resolve(entry, ["browser", "import"])).toBe("./dist/core.js");
});
