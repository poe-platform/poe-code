import { portableEntries } from "./workerd-package.fixture.js";
portableEntries(["@poe-code/safe-js"], []);

import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
function manifest(file: string) { return JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8")); }
function resolve(value: any, conditions: string[]): any {
  if (value === null || typeof value === "string") return value;
  for (const [key, target] of Object.entries(value ?? {})) {
    if (key === "default" || conditions.includes(key)) return resolve(target, conditions);
  }
}
it.each(["safe-js"])("keeps the %s workspace root portable", name => {
  const entry = manifest("../packages/" + name + "/package.json").exports["."];
  expect(resolve(entry, ["workerd", "import"])).toBe(name === "safe-fs" ? "./dist/core.js" : "./dist/workerd.js");
  expect(resolve(entry, ["browser", "import"])).toBe("./dist/core.js");
});
