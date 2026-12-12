import { execSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { parse } from "shell-quote";
import ts from "@typescript/native";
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
    console.log("Packing and installing in a temporary consumer...");
    if (!program.opts().prebuilt) execSync("npm run build", { stdio: "pipe" });
    const dependencies = JSON.parse(execSync("npm query .bundled --workspaces=false", {
      encoding: "utf8", maxBuffer: 32 * 1024 * 1024
    }));
    const publicationDir = path.join(tmpDir, "package");
    await stageRootPackage(rootDir, publicationDir, dependencies);
    execSync(
      `npm pack "${publicationDir}" --pack-destination "${tmpDir}" --silent --ignore-scripts`,
      {
        stdio: "pipe"
      }
    );
    const tarballs = readdirSync(tmpDir).filter((f) => f.endsWith(".tgz"));
    if (!tarballs.length) {
      throw new Error("Failed to locate packed tarball.");
    }

    execSync("npm init -y", { cwd: sdkProjectDir, stdio: "pipe" });
    execSync(`npm install ${tarballs.map(name => `"${path.join(tmpDir, name)}"`).join(" ")} "https://registry.npmjs.org/typescript/-/typescript-${ts.version}.tgz" --loglevel=error`, {
      cwd: sdkProjectDir,
      stdio: "pipe"
    });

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
  const result = spawnSync(process.execPath, [scriptPath], {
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
  const result = spawnSync(process.execPath, [scriptPath], {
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
  const result = spawnSync(process.execPath, [scriptPath], {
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

const installContext = await install();
try {
  const ok =
    run(installContext.sdkProjectDir) &&
    runSdkImportSmoke(installContext.sdkProjectDir) &&
    runCredentialsImportSmoke(installContext.sdkProjectDir) &&
    runConfigImportSmoke(installContext.sdkProjectDir);
  if (ok) {
    console.log("\nAll smoke tests passed.");
  } else {
    console.log("\nSmoke tests failed!");
    process.exitCode = 1;
  }
} finally {
  cleanup(installContext);
}
