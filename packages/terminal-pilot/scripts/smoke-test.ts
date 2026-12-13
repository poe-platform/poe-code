import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { Command } from "commander";

const options = new Command()
  .description("Check a packed TerminalPilot CLI and FUSE installer in isolated npm and Bun consumers")
  .option("--verbose", "Show command output")
  .option("--tarball <path>", "Check an existing package tarball")
  .parse().opts<{ verbose?: boolean; tarball?: string }>();

const root = path.resolve(import.meta.dirname, "../../..");
const outDir = path.join(root, "out");
mkdirSync(outDir, { recursive: true });
const scratch = mkdtempSync(path.join(outDir, "terminal-pilot-smoke-"));
try {
  let tarball = options.tarball && path.resolve(options.tarball);
  if (!tarball) {
    const packed = JSON.parse(execFileSync("npm", ["pack", "--json", "--pack-destination", scratch], {
      cwd: path.resolve(import.meta.dirname, ".."), encoding: "utf8"
    }));
    tarball = path.join(scratch, packed[0].filename);
  }
  const manifest = JSON.parse(execFileSync("tar", ["-xOzf", tarball, "package/package.json"], { encoding: "utf8" }));
  let fixture = readFileSync(new URL("./fuse-consumer.mts", import.meta.url), "utf8");
  if (manifest.name === "terminal-pilot-mcp") {
    fixture += `\nimport { createTerminalPilotMCPGroup } from "terminal-pilot-mcp";
export const group = createTerminalPilotMCPGroup();
assert.ok(group.children.length > 0);
assert.ok(group.children.every(command => command.scope?.includes("mcp")));
`;
  }
  const rootManifest = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  const nodeTypes = JSON.parse(readFileSync(path.join(root, "node_modules/@types/node/package.json"), "utf8"));
  writeFileSync(path.join(scratch, "empty.npmrc"), "");
  for (const installer of ["npm", "bun"]) {
    console.log(`Checking the ${installer} installation...`);
    const cwd = path.join(scratch, installer);
    mkdirSync(cwd);
    writeFileSync(path.join(cwd, "package.json"), JSON.stringify({
      private: true, type: "module",
      dependencies: {
        ...manifest.peerDependencies,
        ...(manifest.dependencies["terminal-pilot"] ? { "terminal-pilot": manifest.dependencies["terminal-pilot"] } : {}),
        [manifest.name]: "file:" + tarball,
        toolcraft: manifest.dependencies.toolcraft,
        typescript: rootManifest.devDependencies.typescript,
        "@types/node": `https://registry.npmjs.org/@types/node/-/node-${nodeTypes.version}.tgz`
      }
    }));
    writeFileSync(path.join(cwd, ".npmrc"),
      "registry=https://registry.npmjs.org/\n@poe-platform:registry=https://registry.npmjs.org/\n@poe-code:registry=https://registry.npmjs.org/\n");
    const execution = {
      cwd, encoding: "utf8" as const, stdio: options.verbose ? "inherit" as const : "pipe" as const,
      env: {
        PATH: process.env.PATH, TMPDIR: scratch,
        NPM_CONFIG_REGISTRY: "https://registry.npmjs.org/",
        NPM_CONFIG_USERCONFIG: path.join(scratch, "empty.npmrc"),
        NPM_CONFIG_GLOBALCONFIG: path.join(scratch, "empty-global.npmrc"),
        NPM_CONFIG_CACHE: path.join(cwd, "lock-cache"),
        npm_config_node_gyp: process.env.npm_config_node_gyp,
        npm_config_devdir: path.join(scratch, "node-gyp"),
        BUN_INSTALL_CACHE_DIR: path.join(cwd, "bun-cache")
      }
    };
    if (installer === "npm") {
      execFileSync("npm", ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"], execution);
      execFileSync("npm", ["ci", "--cache", path.join(cwd, "fresh-cache"), "--no-audit", "--no-fund"], execution);
    } else {
      execFileSync("bun", ["install", "--lockfile-only", "--no-cache"], execution);
      execFileSync("bun", ["install", "--frozen-lockfile", "--no-cache"], execution);
    }
    // Successful public imports cannot reveal unused cores inside bundled dependencies.
    const modules = path.join(cwd, "node_modules");
    const canonicalFs = realpathSync(path.join(modules, "@poe-platform/safe-fs"));
    for (const entry of readdirSync(modules, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || entry.name !== "package.json") continue;
      const dependency = JSON.parse(readFileSync(path.join(entry.parentPath, entry.name), "utf8"));
      if (dependency.name !== "@poe-platform/safe-fs" && dependency.name !== "@poe-code/safe-fs") continue;
      if (realpathSync(entry.parentPath) !== canonicalFs) {
        throw new Error("Duplicate SafeFS runtime: " + entry.parentPath);
      }
    }
    writeFileSync(path.join(cwd, "fuse-consumer.mts"), fixture);
    writeFileSync(path.join(cwd, "tsconfig.json"), JSON.stringify({
      compilerOptions: {
        module: "NodeNext", target: "ES2022", strict: true, noEmitOnError: true, types: ["node"],
        declaration: true, declarationDir: "types"
      },
      files: ["fuse-consumer.mts"]
    }));
    writeFileSync(path.join(cwd, "declaration-consumer.mts"), `
import { fs, services, install, uninstall } from "./types/fuse-consumer.mjs";
import { createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-platform/safe-fs/core";
import { defineGroup } from "toolcraft";
const publicFs: FuseFileSystem = fs;
const installer: typeof services = { terminalPilotInstaller: { fs: publicFs } };
const roundTrip: typeof fs = createMemoryFuseFileSystem();
defineGroup({ name: "installed", children: [install, uninstall] });
${manifest.name === "terminal-pilot-mcp" ? `import { group } from "./types/fuse-consumer.mjs";
defineGroup({ name: "mcp", children: [group] });` : ""}
`);
    writeFileSync(path.join(cwd, "tsconfig.declarations.json"), JSON.stringify({
      compilerOptions: { module: "NodeNext", target: "ES2022", strict: true, noEmit: true, types: ["node"] },
      files: ["declaration-consumer.mts"]
    }));
    const permissions = ["--permission", "--allow-fs-read=" + cwd];
    execFileSync(process.execPath, [...permissions, "--allow-fs-write=" + cwd,
      path.join(cwd, "node_modules/typescript/bin/tsc6"), "-p", "tsconfig.json"], execution);
    execFileSync(process.execPath, [...permissions,
      path.join(cwd, "node_modules/typescript/bin/tsc6"), "-p", "tsconfig.declarations.json"], execution);
    execFileSync(process.execPath, [...permissions, "--allow-addons",
      path.join(cwd, "node_modules", manifest.name, manifest.bin[manifest.name]), "--help"], execution);
    execFileSync(process.execPath, [...permissions, "--allow-addons", path.join(cwd, "fuse-consumer.mjs")], execution);
    execFileSync("bun", [path.join(cwd, "fuse-consumer.mjs")], execution);
  }
  console.log("TerminalPilot installed CLI, types and FUSE consumer checks passed.");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
