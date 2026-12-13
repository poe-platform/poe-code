import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { Command } from "commander";

const options = new Command()
  .description("Check the packed terminal-pilot CLI and FUSE installer in isolated npm and Bun consumers")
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
        "terminal-pilot": "file:" + tarball,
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
    writeFileSync(path.join(cwd, "fuse-consumer.mts"), readFileSync(new URL("./fuse-consumer.mts", import.meta.url)));
    writeFileSync(path.join(cwd, "tsconfig.json"), JSON.stringify({
      compilerOptions: { module: "NodeNext", target: "ES2022", strict: true, noEmitOnError: true, types: ["node"] },
      files: ["fuse-consumer.mts"]
    }));
    const permissions = ["--permission", "--allow-fs-read=" + cwd];
    execFileSync(process.execPath, [...permissions, "--allow-fs-write=" + cwd,
      path.join(cwd, "node_modules/typescript/bin/tsc6"), "-p", "tsconfig.json"], execution);
    execFileSync(process.execPath, [...permissions, "--allow-addons",
      path.join(cwd, "node_modules/terminal-pilot/dist/cli.js"), "--help"], execution);
    execFileSync(process.execPath, [...permissions, "--allow-addons", path.join(cwd, "fuse-consumer.mjs")], execution);
    execFileSync("bun", [path.join(cwd, "fuse-consumer.mjs")], execution);
  }
  console.log("TerminalPilot installed CLI, types and FUSE consumer checks passed.");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
