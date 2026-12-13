import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { installedPackage, publishedEntry } from "./safe-bash-published.fixture.js";

const root = resolve(import.meta.dirname, "..");
const metadata = JSON.parse(readFileSync(resolve(root, "packages/safe-bash/package.json"), "utf8"));
const packages = Object.keys({ ...metadata.dependencies, ...metadata.devDependencies })
  .filter(name => name.startsWith("safe-bash-"))
  .map(name => ({ name, manifest: JSON.parse(readFileSync(resolve(installedPackage(name), "package.json"), "utf8")) }));
const commands = packages.filter(pkg => pkg.name.startsWith("safe-bash-command-"));

function exportedNames(file: string, visited = new Set<string>()): Set<string> {
  if (visited.has(file)) return new Set();
  visited.add(file);
  const names = new Set<string>();
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  for (const statement of source.statements) {
    if (ts.isExportDeclaration(statement)) {
      if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
        for (const entry of statement.exportClause.elements) names.add(entry.name.text);
      } else if (statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)) {
        const specifier = statement.moduleSpecifier.text;
        const parts = specifier.split("/");
        const packageName = parts.splice(0, specifier.startsWith("@") ? 2 : 1).join("/");
        const target = specifier.startsWith(".")
          ? resolve(dirname(file), specifier.endsWith(".js") ? specifier.slice(0, -3) + (file.endsWith(".d.ts") ? ".d.ts" : ".ts") : specifier)
          : publishedEntry(packageName, parts.length ? "./" + parts.join("/") : ".", "types");
        if (existsSync(target)) for (const name of exportedNames(target, visited)) names.add(name);
      }
    } else if (ts.canHaveModifiers(statement) && ts.getModifiers(statement)?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
      if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) if (ts.isIdentifier(declaration.name)) names.add(declaration.name.text);
      } else if ("name" in statement && statement.name && ts.isIdentifier(statement.name as ts.Node)) names.add((statement.name as ts.Identifier).text);
    }
  }
  return names;
}

const sdk = new Set([
  ...exportedNames(resolve(root, "packages/safe-bash/src/core.ts")),
  ...exportedNames(resolve(root, "packages/safe-bash/src/optional.ts")),
]);
describe("public command API", () => {
  for (const { name: workspace, manifest } of commands) {
    const name = workspace.slice("safe-bash-command-".length);
    const title = name.split("-").map(word => word[0]!.toUpperCase() + word.slice(1)).join("");
    const pluginName = title[0]!.toLowerCase() + title.slice(1);
    it(`${name} exposes its public command contract on supported platforms`, () => {
      // These existing integrations intentionally retain their established APIs.
      // Extraction must not invent factories or reopen a retired command route.
      if (name === "safejs") {
        expect(metadata.exports).not.toHaveProperty("./commands/safejs");
        expect(metadata.poeCode.integration.privateWorkspaces[workspace].portable).toBe(true);
        const bridge = exportedNames(publishedEntry(workspace, ".", "types"));
        for (const symbol of ["createSafeJsCommands", "SafeJsCommandDialect", "SafeJsCommandsOptions", "SafeJsCommandLimitError"]) expect(bridge.has(symbol), symbol).toBe(true);
        for (const symbol of ["createSafeJsCommands", "safeJsCommands", "SafeJsCommandsOptions", "SafeJsCommandLimitError"]) expect(sdk.has(symbol), symbol).toBe(true);
        return;
      }
      const adapter = ({ xmllint: "xml", "playwright-cli": "playwright" } as Record<string, string>)[name] ?? name;
      const source = resolve(root, `packages/safe-bash/src/commands/${adapter}/index.ts`);
      const exported = new Set(sdk);
      const companion = manifest.poeCode?.safeLibraryExports?.["safe-bash"]?.[`./commands/${adapter}`];
      const nodeOnly = name === "tesseract" || name === "ocrmypdf" || name === "ruby";
      if (existsSync(source)) {
        if (companion === undefined || nodeOnly) expect(metadata.exports).toHaveProperty(`./commands/${adapter}`);
        else expect(metadata.exports).not.toHaveProperty(`./commands/${adapter}`);
        for (const symbol of exportedNames(source)) exported.add(symbol);
      }
      if (companion !== undefined) {
        const entry = manifest.exports[companion];
        expect(entry).toMatchObject(nodeOnly
          ? { types: "./dist/index.d.ts", import: "./dist/index.js", browser: null, workerd: null }
          : { browser: expect.any(String), workerd: expect.any(String) });
        for (const target of nodeOnly ? [entry.import] : [entry.browser, entry.workerd]) {
          const source = resolve(installedPackage(workspace), target.replace(".js", ".d.ts"));
          for (const symbol of exportedNames(source)) exported.add(symbol);
        }
      } else if (!nodeOnly) {
        expect(metadata.poeCode.integration.privateWorkspaces[workspace]).toHaveProperty("portable", true);
      }
      const packageExports = exportedNames(publishedEntry(workspace, ".", "types"));
      const symbols = name === "playwright-cli" ? ["createPlaywrightCli", "PlaywrightCliOptions"]
        : name === "python" ? ["pythonCommands", "createPythonCommands", "PythonCommandsOptions", "pythonExecutorCommands", "createPythonExecutorCommands"]
        : [`${pluginName}Commands`, `create${title}Commands`, `create${title}Command`, `${title}CommandsOptions`];
      if (name === "xz") symbols.push("createUnxzCommand", "createXzcatCommand");
      for (const symbol of symbols) expect(packageExports.has(symbol), `${workspace}: ${symbol}`).toBe(true);
      for (const symbol of symbols) expect(exported.has(symbol), symbol).toBe(true);
    });
  }
  for (const name of ["safe-bash-contracts", "safe-bash-csv-engine", "safe-bash-xml-engine", "safe-bash-compression-engine"]) {
    it(`${name} is portable`, () => expect(metadata.poeCode.integration.privateWorkspaces[name]).toHaveProperty("portable", true));
  }
});
