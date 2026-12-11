import { readFileSync, existsSync } from "node:fs";
import { expect, it } from "vitest";

it("owns patch regressions and canonical dependencies in the private workspace", () => {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const manifest = JSON.parse(read("packages/safe-bash-command-patch/package.json"));
  expect(manifest.private).toBe(true);
  expect(manifest.dependencies).toEqual({});
  expect(manifest.devDependencies).not.toHaveProperty("@poe-platform/safe-bash");
  expect(manifest.devDependencies).toHaveProperty("safe-bash-contracts");
  expect(manifest.devDependencies).toHaveProperty("safe-bash-diff-engine");
  for (const dependency of ["safe-bash-contracts", "safe-bash-diff-engine"])
    expect(manifest.devDependencies[dependency]).toMatch(/^npm:@poe-platform\//);
  expect(existsSync(new URL("../packages/safe-bash-command-patch/src/patch-parser.test.ts", import.meta.url))).toBe(true);
});

it("checks patch against published dependencies without scheduling their builds or suites", () => {
  const read = (name: string) => JSON.parse(readFileSync(new URL("../" + name, import.meta.url), "utf8"));
  expect(read("package.json").workspaces).toEqual(["packages/safe-bash-command-patch"]);
  const turbo = read("turbo.json");
  expect(turbo.tasks.build.dependsOn).toEqual([]);
  expect(turbo.tasks["test:unit"].dependsOn).toEqual(["build"]);
});
