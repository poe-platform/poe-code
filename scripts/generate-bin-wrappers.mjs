import path from "node:path";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { assertSafeOutputDirectory } from "./guard-package-dist.mjs";
import { versionGateSnippet } from "./node-version-gate.mjs";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(currentDir, "..");
const distDir = path.join(rootDir, "dist");
const binDir = path.join(distDir, "bin");

await mkdir(binDir, { recursive: true });

for (const [name, entry, method] of [
  ["poe-agent", "../cli/poe-agent-main.js", "poeAgentMain"],
  ["poe-superintendent-mcp", "../superintendent-mcp.js", "main"]
]) {
  const filename = path.join(binDir, name + ".js");
  await assertSafeOutputDirectory(rootDir, filename);
  const contents = [
    "#!/usr/bin/env node",
    versionGateSnippet(name),
    `import(${JSON.stringify(entry)}).then(function (m) { m.${method}(); }).catch(function (err) { console.error(err); process.exit(1); })`,
    ""
  ].join("\n");
  await writeFile(filename, contents, { encoding: "utf8" });
  await chmod(filename, 0o755);
}
