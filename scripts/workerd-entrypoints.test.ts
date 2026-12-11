import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
const root = new URL("../", import.meta.url);
it.each(["poe-code/safe-js/core", "poe-code/safejs/core"])("%s exposes the portable core to browser consumers", specifier => {
  const resolved = execFileSync(process.execPath, ["--conditions=browser", "--input-type=module", "-e",
    `console.log(import.meta.resolve(${JSON.stringify(specifier)}));`
  ], { cwd: root, encoding: "utf8" }).trim();
  expect(resolved).toBe(new URL("dist/published/safe-js/core.browser.js", root).href);
});
