import { portableEntries, conditionalExports } from "./workerd-package.fixture.js";
portableEntries(["@poe-platform/safe-bash/contracts", "@poe-platform/safe-bash/contracts/index", "@poe-platform/safe-bash/contracts/path", "@poe-platform/safe-bash/commands/op", "@poe-platform/safe-bash/contracts/node", "@poe-platform/safe-bash/contracts/node-path", "@poe-platform/safe-bash/commands/node", "@poe-platform/safe-bash/trap", "@poe-platform/safe-bash/shuf", "@poe-platform/safe-bash/read", "@poe-platform/safe-bash/mapfile", "@poe-platform/safe-bash/yes", "@poe-platform/safe-bash/dd", "@poe-platform/safe-bash/core"], ["packages/safe-bash/src/shell/extensions/trap/index.ts", "packages/safe-bash/src/contracts/node.ts", "packages/safe-bash/src/contracts/node-path.ts", "packages/safe-bash/src/commands/node/browser.ts", "packages/safe-bash/src/commands/regex-execution/matching.ts"]);
conditionalExports("safe-bash");

import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import ts from "typescript";
function manifest(file: string) { return JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8")); }
function resolve(value: any, conditions: string[]): any {
  if (value === null || typeof value === "string") return value;
  for (const [key, target] of Object.entries(value ?? {})) {
    if (key === "default" || conditions.includes(key)) return resolve(target, conditions);
  }
}
it.each(["./contracts", "./contracts/index", "./contracts/path", "./commands/op", "./commands/docx", "./commands/python", "./commands/python/worker", "./commands/playwright", "./playwright"])("keeps portable safe-bash route %s ahead of import", route => {
  const entry = manifest("../packages/safe-bash/package.json").exports[route];
  expect(resolve(entry, ["workerd", "worker", "import"])).toBe(entry.browser);
  expect(resolve(entry, ["browser", "import"])).toBe(entry.browser);
});
it("exports optional Shell and agentCommands from the portable core", () => {
  const source = ts.createSourceFile("optional.ts", readFileSync(new URL("../packages/safe-bash/src/optional.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
  const entry = source.statements.find(statement => ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause) && statement.exportClause.elements.some(element => element.name.text === "Shell")) as ts.ExportDeclaration;
  expect((entry.moduleSpecifier as ts.StringLiteral).text).toBe("./core.js");
});

import { resolveCommandExportBuilds } from "./safe-command-publication.mjs";
  it("leaves Pandoc publication to the portable build instead of overriding it with a Node recipe", () => {
    const manifest = JSON.parse(readFileSync(new URL("../packages/safe-bash/package.json", import.meta.url), "utf8"));
    const builds = resolveCommandExportBuilds("/repo", manifest, {}, [], { alias: {}, external: [] });
    expect(builds.some(build => build.outfile.includes("/pandoc/"))).toBe(false);
    for (const name of ["docx", "python", "python/worker", "playwright", "pandoc", "xmllint"]) {
      const exported = manifest.exports[`./commands/${name}`];
      expect(exported.workerd, name).toBe(exported.browser);
      expect(typeof exported.workerd, name).toBe("string");
      expect(Object.keys(exported).indexOf("workerd"), name).toBeLessThan(Object.keys(exported).indexOf("import"));
    }
  });
