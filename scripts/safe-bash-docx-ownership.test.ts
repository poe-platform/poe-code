import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { findPackageJSON } from "node:module";
import { expect, test } from "vitest";

const root = new URL("../", import.meta.url);
const enginePath = path.dirname(findPackageJSON("safe-bash-docx-engine", import.meta.url)!);
test("DOCX parsing, discovery and execution belong to the command above the reusable engine", () => {
  for (const file of ["command.ts", "discovery.ts", "inspection-command.ts"]) {
    expect(existsSync(new URL(`packages/safe-bash-command-docx/src/${file}`, root)), file).toBe(true);
    expect(existsSync(path.join(enginePath, "dist", file.replace(".ts", ".js"))), file).toBe(false);
  }
  const engine = JSON.parse(readFileSync(path.join(enginePath, "package.json"), "utf8"));
  for (const field of ["dependencies", "devDependencies", "peerDependencies"]) {
    expect(Object.keys(engine[field] ?? {})).not.toContain("safe-bash-command-docx");
  }
});
