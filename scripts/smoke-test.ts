import { execSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { parse } from "shell-quote";
import { stageRootPackage } from "./stage-root-package.mjs";

// ── Smoke test commands ──────────────────────────────────────
// Each entry is a command that must exit 0.
// Edit this list to add or remove smoke tests.
const COMMANDS = [
  "poe-code --version",
  "poe-code --help",


  "poe-code configure --help",
  "poe-code spawn --help",
  "poe-code models --help",
  "poe-code usage --help",
  "poe-code configure claude-code --yes --dry-run --verbose",
  "poe-code configure codex --yes --dry-run --verbose",
  "poe-code configure opencode --yes --dry-run --verbose",
  "poe-code unconfigure claude-code --dry-run --verbose",
  "poe-code spawn claude-code 'hello' --mode yolo --dry-run --verbose",
  "poe-code login --dry-run",
  "poe-code install --yes --dry-run --verbose",
  "poe-code github-workflows --help",
  "poe-code github-workflows list",
  "poe-code github-workflows prompt-preview github-issue-opened",
  "poe-code github-workflows prompt-preview fix-vulnerabilities"
];
// ─────────────────────────────────────────────────────────────

const program = new Command()
  .description("Run smoke tests against the packed CLI")
  .option("--verbose", "Show command output")
  .option("--prebuilt", "Pack existing build outputs without rebuilding")
  .option("--tarball <path>", "Check an existing package tarball")
  .parse();

const verbose = program.opts().verbose as boolean;

type InstallContext = {
  packageDir: string;
  sdkProjectDir: string;
};

async function install(): Promise<InstallContext> {
  const rootDir = fileURLToPath(new URL("../", import.meta.url));
  const outDir = path.join(rootDir, "out");
  mkdirSync(outDir, { recursive: true });
  const tmpDir = mkdtempSync(path.join(outDir, "poe-smoke-"));
  const sdkProjectDir = mkdtempSync(path.join(outDir, "poe-smoke-sdk-"));
  const context = { packageDir: tmpDir, sdkProjectDir };
  try {
    let tarball = program.opts().tarball as string | undefined;
    if (tarball) {
      tarball = path.resolve(tarball);
    } else {
      console.log("Packing the CLI...");
      if (!program.opts().prebuilt) execSync("npm run build", { stdio: "pipe" });
      const dependencies = JSON.parse(execSync("npm query .bundled --workspaces=false", {
        encoding: "utf8", maxBuffer: 32 * 1024 * 1024
      }));
      const publicationDir = path.join(tmpDir, "package");
      await stageRootPackage(rootDir, publicationDir, dependencies);
      execSync(
        `npm pack "${publicationDir}" --pack-destination "${tmpDir}" --silent --ignore-scripts`,
        { stdio: "pipe" }
      );
      const tarballs = readdirSync(tmpDir).filter((f) => f.endsWith(".tgz"));
      if (tarballs.length !== 1) {
        throw new Error("Expected exactly one packed tarball.");
      }
      tarball = path.join(tmpDir, tarballs[0]!);
    }

    console.log("Installing in temporary consumers...");
    const rootManifest = JSON.parse(readFileSync(path.join(rootDir, "package.json"), "utf8"));
    const nodeTypes = JSON.parse(readFileSync(new URL("../node_modules/@types/node/package.json", import.meta.url), "utf8"));
    writeFileSync(path.join(sdkProjectDir, "empty.npmrc"), "");
    for (const installer of ["npm", "bun"]) {
      const cwd = path.join(sdkProjectDir, installer);
      mkdirSync(cwd);
      writeFileSync(path.join(cwd, "package.json"), JSON.stringify({
        private: true,
        type: "module",
        dependencies: {
          "poe-code": "file:" + tarball,
          typescript: rootManifest.devDependencies.typescript,
          "@types/node": `https://registry.npmjs.org/@types/node/-/node-${nodeTypes.version}.tgz`
        }
      }));
      writeFileSync(path.join(cwd, ".npmrc"),
        "registry=https://registry.npmjs.org/\n@poe-platform:registry=https://registry.npmjs.org/\n@poe-code:registry=https://registry.npmjs.org/\n");
      // Consumer installs must not inherit publishing credentials or registry caches.
      const options = {
        cwd,
        stdio: "pipe" as const,
        env: {
          PATH: process.env.PATH,
          TMPDIR: sdkProjectDir,
          NPM_CONFIG_REGISTRY: "https://registry.npmjs.org/",
          NPM_CONFIG_USERCONFIG: path.join(sdkProjectDir, "empty.npmrc"),
          NPM_CONFIG_GLOBALCONFIG: path.join(sdkProjectDir, "empty-global.npmrc"),
          NPM_CONFIG_CACHE: path.join(sdkProjectDir, "fresh-npm-cache"),
          BUN_INSTALL_CACHE_DIR: path.join(sdkProjectDir, "bun-cache")
        }
      };
      if (installer === "npm") {
        execSync("npm install --no-audit --no-fund --loglevel=error", options);
      } else {
        execSync("bun install --no-cache", options);
      }
    }

    return context;
  } catch (error) {
    cleanup(context);
    throw error;
  }
}

function cleanup(context: InstallContext) {
  rmSync(context.packageDir, { recursive: true, force: true });
  rmSync(context.sdkProjectDir, { recursive: true, force: true });
}

function run(sdkProjectDir: string): boolean {
  let failed = false;

  for (const cmd of COMMANDS) {
    const arguments_ = parse(cmd);
    if (
      !arguments_.length ||
      !arguments_.every((argument): argument is string => typeof argument === "string")
    ) {
      throw new Error(`Smoke command must contain only literal arguments: ${cmd}`);
    }
    const [binary, ...args] = arguments_;
    const result = spawnSync(path.join(sdkProjectDir, "node_modules", ".bin", binary!), args, {
      cwd: sdkProjectDir,
      encoding: "utf-8",
      timeout: 30_000,
      env: { ...process.env, POE_CODE_OAUTH_LOGIN: "0" }
    });

    const output = (result.stdout || "") + (result.stderr || "");
    const passed = result.status === 0;

    if (passed) {
      console.log(`  \u2713 ${cmd}`);
    } else {
      console.log(`  \u2717 ${cmd} (exit ${result.status})`);
      failed = true;
    }

    if (verbose || !passed) {
      const lines = output.trimEnd().split("\n");
      for (const line of lines) {
        console.log(`    \u2502 ${line}`);
      }
      console.log();
    }
  }

  return !failed;
}

function runSdkImportSmoke(sdkProjectDir: string): boolean {
  const scriptPath = path.join(sdkProjectDir, "sdk-smoke.mjs");
  writeFileSync(
    scriptPath,
    ['import {getPoeApiKey, spawn} from "poe-code";', 'if (typeof spawn !== "function") throw new Error("Missing spawn SDK");', 'if (await getPoeApiKey() !== "smoke-test-key") throw new Error("Credentials SDK failed");'].join("\n"),
    "utf8"
  );

  const label = "poe-code sdk import smoke";
  const result = spawnSync(process.execPath, ["--permission", "--allow-fs-read=" + sdkProjectDir, scriptPath], {
    cwd: sdkProjectDir,
    encoding: "utf-8",
    timeout: 30_000,
    env: {
      ...process.env,
      POE_API_KEY: "smoke-test-key"
    }
  });

  const output = (result.stdout || "") + (result.stderr || "");
  const passed = result.status === 0;

  if (passed) {
    console.log(`  \u2713 ${label}`);
  } else {
    console.log(`  \u2717 ${label} (exit ${result.status})`);
  }

  if (verbose || !passed) {
    const lines = output.trimEnd().split("\n");
    for (const line of lines) {
      console.log(`    \u2502 ${line}`);
    }
    console.log();
  }

  return passed;
}

function runCredentialsImportSmoke(sdkProjectDir: string): boolean {
  const scriptPath = path.join(sdkProjectDir, "credentials-smoke.mjs");
  writeFileSync(
    scriptPath,
    [
      'import { getPoeApiKey } from "poe-code/credentials";',
      "const key = await getPoeApiKey();",
      'if (key !== "smoke-test-key") {',
      "  throw new Error(`Unexpected API key: ${key}`);",
      "}",
      ""
    ].join("\n"),
    "utf8"
  );

  const label = "poe-code credentials import smoke";
  const result = spawnSync(process.execPath, ["--permission", "--allow-fs-read=" + sdkProjectDir, scriptPath], {
    cwd: sdkProjectDir,
    encoding: "utf-8",
    timeout: 30_000,
    env: {
      ...process.env,
      POE_API_KEY: "smoke-test-key"
    }
  });

  const output = (result.stdout || "") + (result.stderr || "");
  const passed = result.status === 0 && output.length === 0;

  if (passed) {
    console.log(`  \u2713 ${label}`);
  } else {
    console.log(`  \u2717 ${label} (exit ${result.status})`);
  }

  if (verbose || !passed) {
    const lines = output.trimEnd().split("\n");
    for (const line of lines) {
      console.log(`    \u2502 ${line}`);
    }
    console.log();
  }

  return passed;
}

function runConfigImportSmoke(sdkProjectDir: string): boolean {
  const scriptPath = path.join(sdkProjectDir, "config-smoke.mjs");
  writeFileSync(
    scriptPath,
    [
      'import { createConfigStore } from "poe-code/config";',
      'import { createMockFs } from "poe-code/config/testing";',
      'if (typeof createConfigStore !== "function" || typeof createMockFs !== "function") {',
      '  throw new Error("Expected released config APIs to be functions.");',
      "}",
      ""
    ].join("\n"),
    "utf8"
  );

  const label = "poe-code config import smoke";
  const result = spawnSync(process.execPath, ["--permission", "--allow-fs-read=" + sdkProjectDir, scriptPath], {
    cwd: sdkProjectDir,
    encoding: "utf-8",
    timeout: 30_000
  });
  const output = (result.stdout || "") + (result.stderr || "");
  const passed = result.status === 0 && output.length === 0;

  console.log(passed ? `  \u2713 ${label}` : `  \u2717 ${label} (exit ${result.status})`);
  if (verbose || !passed) {
    for (const line of output.trimEnd().split("\n")) {
      console.log(`    \u2502 ${line}`);
    }
    console.log();
  }
  return passed;
}

function runFuseConsumerSmoke(sdkProjectDir: string): boolean {
  // Public entrypoint identity alone cannot detect unused cores in nested bundles.
  const modules = path.join(sdkProjectDir, "node_modules");
  for (const entry of readdirSync(modules, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || entry.name !== "package.json") continue;
    const manifest = JSON.parse(readFileSync(path.join(entry.parentPath, entry.name), "utf8"));
    if (manifest.name !== "@poe-platform/safe-fs" && manifest.name !== "@poe-code/safe-fs") continue;
    if (realpathSync(entry.parentPath) !== realpathSync(path.join(modules, "@poe-platform/safe-fs"))) {
      throw new Error("Duplicate SafeFS runtime: " + entry.parentPath);
    }
  }
  writeFileSync(path.join(sdkProjectDir, "root-fuse-consumer.mts"),
    readFileSync(new URL("./fixtures/root-fuse-consumer.mts", import.meta.url)));
  writeFileSync(path.join(sdkProjectDir, "tsconfig.json"), JSON.stringify({
    compilerOptions: {
      module: "NodeNext", target: "ES2022", strict: true,
      noEmitOnError: true, types: ["node"], declaration: true, declarationDir: "types"
    },
    files: ["root-fuse-consumer.mts"]
  }));
  writeFileSync(path.join(sdkProjectDir, "declaration-consumer.mts"), `
import { fs, Shell, makeFsModule } from "./types/root-fuse-consumer.mjs";
import { createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-platform/safe-fs/core";
const publicFs: FuseFileSystem = fs;
const rootFs: typeof fs = createMemoryFuseFileSystem();
new Shell({ fs: publicFs });
makeFsModule({ adapter: rootFs });
// Valid inputs alone also compile when declarations erase types or handle brands.
// @ts-expect-error Emitted filesystems must reject incomplete adapters.
const invalidFs: typeof fs = {};
// @ts-expect-error Inodes must remain opaque.
await fs.getattr(1n);
// @ts-expect-error Unbranded objects must not manufacture inodes.
const invalidInode: typeof fs.root = {};
const file = await fs.open(fs.root, { access: "read" });
const directory = await fs.opendir(fs.root);
// @ts-expect-error File reads must reject directory handles.
await fs.read(fs.root, directory, 0n, 1);
// @ts-expect-error Directory reads must reject file handles.
await fs.readdir(fs.root, file, 0n, 1);
// @ts-expect-error File handles must not be usable as inodes.
await fs.getattr(file);
// @ts-expect-error The root Shell must reject incomplete filesystem adapters.
new Shell({ fs: {} });
// @ts-expect-error The root SafeJS module must reject incomplete filesystem adapters.
makeFsModule({ adapter: {} });
${["poe-code/safe-fs", "poe-code/safe-fs/core", "@poe-platform/safe-fs", "@poe-platform/safe-fs/core"].flatMap((specifier, index) =>
  ["FileSystem", "FileDescriptor", "FileSystemCapabilities"].map(name =>
    `// @ts-expect-error The inode FUSE API must not retain the legacy ${name} export.\ntype Legacy${name}${index} = import(${JSON.stringify(specifier)}).${name};`
  )).join("\n")}
`);
  writeFileSync(path.join(sdkProjectDir, "tsconfig.declarations.json"), JSON.stringify({
    compilerOptions: {
      module: "NodeNext", target: "ES2022", strict: true, noEmit: true, types: ["node"]
    },
    files: ["declaration-consumer.mts"]
  }));
  // The JavaScript compiler obeys Node's filesystem permissions; the native compiler does not.
  for (const [label, binary, args] of [
    ["FUSE consumer types", process.execPath, ["--permission", "--allow-fs-read=" + sdkProjectDir, "--allow-fs-write=" + sdkProjectDir,
      path.join(sdkProjectDir, "node_modules/typescript/bin/tsc6"), "-p", "tsconfig.json"]],
    ["FUSE emitted consumer declarations", process.execPath, ["--permission", "--allow-fs-read=" + sdkProjectDir,
      path.join(sdkProjectDir, "node_modules/typescript/bin/tsc6"), "-p", "tsconfig.declarations.json"]],
    ["FUSE consumer Node runtime", process.execPath, ["--permission", "--allow-fs-read=" + sdkProjectDir, path.join(sdkProjectDir, "root-fuse-consumer.mjs")]],
    ["FUSE consumer Bun runtime", "bun", [path.join(sdkProjectDir, "root-fuse-consumer.mjs")]]
  ] as const) {
    const result = spawnSync(binary, args, {
      cwd: sdkProjectDir, encoding: "utf8", timeout: 30_000
    });
    const passed = result.status === 0;
    console.log(passed ? `  \u2713 ${label}` : `  \u2717 ${label} (exit ${result.status})`);
    if (verbose || !passed) {
      console.log((result.stdout || "") + (result.stderr || "") + (result.error?.message || ""));
    }
    if (!passed) return false;
  }
  return true;
}

const installContext = await install();
try {
  let ok = true;
  for (const installer of ["npm", "bun"]) {
    const directory = path.join(installContext.sdkProjectDir, installer);
    console.log(`Checking the ${installer} installation...`);
    const passed = run(directory) && runSdkImportSmoke(directory) &&
      runCredentialsImportSmoke(directory) && runConfigImportSmoke(directory) && runFuseConsumerSmoke(directory);
    ok = passed && ok;
  }
  if (ok) {
    console.log("\nAll smoke tests passed.");
  } else {
    console.log("\nSmoke tests failed!");
    process.exitCode = 1;
  }
} finally {
  cleanup(installContext);
}
