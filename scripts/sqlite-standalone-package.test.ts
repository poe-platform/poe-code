import { beforeEach, expect, it, vi } from "vitest";
import { fs, vol } from "memfs";
import { prepareStandalonePackage } from "../packages/safe-bash-command-sqlite3/scripts/package-standalone.mjs";

vi.mock("node:fs", () => ({ default: fs }));

beforeEach(() => vol.reset());

it("ships the retained implementation and declarations using the consumer's runtime", () => {
  vol.fromJSON({
    "/sqlite/package.json": JSON.stringify({ name: "safe-bash-command-sqlite3", version: "0.0.2", private: true,
      license: "MIT", type: "module", main: "dist/index.js", types: "dist/index.d.ts",
      exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } },
      scripts: { build: "tsc" }, devDependencies: { "safe-bash-contracts": "private" }, poeCode: {} }),
    "/sqlite/README.md": "SQLite plugin",
    "/sqlite/LICENSE": "MIT license",
    "/sqlite/dist/index.js": 'import { commandRuntimeIdentity } from "safe-bash-contracts";\nexport { value } from "./engine.js";',
    "/sqlite/dist/index.d.ts": 'import type { VirtualShellPlugin } from "safe-bash-contracts";\nexport declare function sqlite3Commands(): VirtualShellPlugin;',
    "/sqlite/dist/engine.js": 'import { yieldTurn } from "safe-bash-contracts/yield";\nimport { PagedStorage } from "@poe-code/safe-fs/storage";\nexport const value = "safe-bash-contracts";',
    "/sqlite/dist/engine.d.ts": 'export declare const value: string;',
    "/sqlite/dist/index.js.map": "development map",
    "/sqlite/dist/test-cases.json": "[]"
  });
  prepareStandalonePackage("/sqlite", "/standalone", "source-revision");
  const manifest = JSON.parse(fs.readFileSync("/standalone/package.json", "utf8") as string);
  expect(manifest).toMatchObject({ name: "@poe-platform/safe-bash-command-sqlite3", version: "0.0.2",
    gitHead: "source-revision", peerDependencies: {
      "@poe-platform/safe-bash": ">=1.0.157 <2", "@poe-platform/safe-fs": ">=1.0.157 <2"
    } });
  for (const field of ["private", "dependencies", "devDependencies", "scripts", "poeCode"]) expect(manifest).not.toHaveProperty(field);
  expect(fs.readFileSync("/standalone/dist/index.js", "utf8")).toContain('from "@poe-platform/safe-bash/contracts"');
  expect(fs.readFileSync("/standalone/dist/index.d.ts", "utf8")).toContain('from "@poe-platform/safe-bash/contracts"');
  expect(fs.readFileSync("/standalone/dist/engine.js", "utf8")).toBe('import { yieldTurn } from "@poe-platform/safe-bash/contracts/yield";\nimport { PagedStorage } from "@poe-platform/safe-fs/storage";\nexport const value = "safe-bash-contracts";');
  expect(fs.readdirSync("/standalone/dist").sort()).toEqual(["engine.d.ts", "engine.js", "index.d.ts", "index.js"]);
  expect(fs.readFileSync("/standalone/LICENSE", "utf8")).toBe("MIT license");
  expect(fs.readFileSync("/sqlite/dist/index.js", "utf8")).toContain('from "safe-bash-contracts"');
  fs.writeFileSync("/sqlite/dist/engine.js", 'import "private-engine";');
  expect(() => prepareStandalonePackage("/sqlite", "/another", "revision"))
    .toThrow("Unexpected standalone runtime dependency: private-engine");
});
