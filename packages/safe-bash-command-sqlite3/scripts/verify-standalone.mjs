import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { prepareStandalonePackage } from "./package-standalone.mjs";

const source = fileURLToPath(new URL("../", import.meta.url));
const root = path.resolve(source, "../..");
const output = path.join(root, "out/sqlite-standalone-release");
const revision = process.env.GITHUB_SHA ?? execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
fs.rmSync(output, { recursive: true, force: true });
prepareStandalonePackage(source, path.join(output, "package"), revision);
const env = { ...process.env, NPM_CONFIG_CACHE: path.join(output, "pack-cache") };
const [packed] = JSON.parse(execFileSync("npm", ["pack", "./package", "--ignore-scripts", "--json"], { cwd: output, env, encoding: "utf8" }));
assert.ok(packed.files.some(file => file.path === "dist/index.d.ts"));
assert.ok(packed.files.some(file => file.path === "dist/engine.js"));
assert.ok(packed.files.some(file => file.path === "LICENSE"));
for (const file of packed.files) assert.ok(["LICENSE", "README.md", "package.json"].includes(file.path)
  || file.path.startsWith("dist/") && (file.path.endsWith(".js") || file.path.endsWith(".d.ts")), file.path);
fs.writeFileSync(path.join(output, "pack.json"), JSON.stringify([{ ...packed, gitHead: revision }], null, 2) + "\n");
fs.writeFileSync(path.join(output, "empty.npmrc"), "");
try {
  for (const manager of ["npm", "bun"]) {
    const consumer = path.join(output, manager);
    fs.mkdirSync(consumer);
    fs.writeFileSync(path.join(consumer, "package.json"), JSON.stringify({ private: true, type: "module", dependencies: {
      [packed.name]: "file:../" + packed.filename,
      "@poe-platform/safe-bash": "1.0.157", "@poe-platform/safe-fs": "1.0.157"
    } }, null, 2));
    fs.writeFileSync(path.join(consumer, ".npmrc"), "registry=https://registry.npmjs.org/\n@poe-platform:registry=https://registry.npmjs.org/\n@poe-code:registry=https://registry.npmjs.org/\n");
    const cleanEnv = { PATH: process.env.PATH, TZ: "UTC",
      NPM_CONFIG_USERCONFIG: path.join(consumer, ".npmrc"), NPM_CONFIG_GLOBALCONFIG: path.join(output, "empty.npmrc"),
      NPM_CONFIG_CACHE: path.join(consumer, "cache"), BUN_INSTALL_CACHE_DIR: path.join(consumer, "bun-cache") };
    execFileSync(manager, ["install", "--ignore-scripts", ...(manager === "npm" ? ["--no-audit", "--no-fund"] : ["--no-cache"])], { cwd: consumer, env: cleanEnv, stdio: "inherit" });
    if (manager === "npm") {
      const lock = JSON.parse(fs.readFileSync(path.join(consumer, "package-lock.json"), "utf8"));
      for (const [location, entry] of Object.entries(lock.packages)) {
        if (!location || entry.inBundle) continue;
        assert.ok(entry.resolved?.startsWith("https://registry.npmjs.org/") || entry.resolved === "file:../" + packed.filename, location);
      }
    }
    fs.copyFileSync(path.join(source, "scripts/installed-runtime.mjs"), path.join(consumer, "installed-runtime.mjs"));
    execFileSync(process.execPath, ["installed-runtime.mjs"], { cwd: consumer, env: cleanEnv, stdio: "inherit" });
    fs.writeFileSync(path.join(consumer, "consumer.ts"), 'import { Shell } from "@poe-platform/safe-bash";\nimport { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";\nimport { sqlite3Commands, type Sqlite3CommandsOptions } from "@poe-platform/safe-bash-command-sqlite3";\nconst options: Sqlite3CommandsOptions = {};\nnew Shell({ fs: createMemoryFuseFileSystem() }).use(sqlite3Commands(options));\n');
    fs.writeFileSync(path.join(consumer, "tsconfig.json"), JSON.stringify({ compilerOptions: {
      target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", noEmit: true, strict: true, skipLibCheck: true, types: []
    }, files: ["consumer.ts"] }));
    execFileSync(process.execPath, [path.join(root, "node_modules/typescript/bin/tsc"), "-p", consumer], { cwd: consumer, stdio: "inherit" });
  }
  console.log(`${packed.name}@${packed.version}\nSource: ${revision}\n${packed.integrity}\n${packed.size} bytes; npm and Bun consumers verified`);
} finally {
  for (const filename of ["npm", "bun", "package", "pack-cache", "empty.npmrc"]) fs.rmSync(path.join(output, filename), { recursive: true, force: true });
}
