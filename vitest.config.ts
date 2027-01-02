import { defineConfig, Plugin } from "vitest/config";
import { loadTestEnv } from "./tests/test-env.js";
import path from "path";
import fs from "fs";

loadTestEnv();

// Plugin to load .mustache and .md files as raw text (like esbuild's text loader)
function rawTextPlugin(): Plugin {
  return {
    name: "raw-text",
    transform(code, id) {
      if (id.endsWith(".mustache") || id.endsWith(".md") || id.endsWith(".log")) {
        // We can just use the code that vitest already read from disk
        return {
          code: `export default ${JSON.stringify(code)};`,
          map: null
        };
      }
    }
  };
}

const runtimeTarget = (target: unknown): string | undefined => {
  if (typeof target === "string") return target;
  if (target && typeof target === "object" && !Array.isArray(target)) {
    for (const [condition, value] of Object.entries(target)) {
      if (["node", "import", "default"].includes(condition)) {
        const resolved = runtimeTarget(value);
        if (resolved !== undefined) return resolved;
      }
    }
  }
  return undefined;
};

// Source aliases cross package boundaries; resolve private imports in their owner.
function workspaceImportsPlugin(): Plugin {
  const packagesDir = path.resolve(__dirname, "packages");
  return {
    name: "workspace-private-imports",
    enforce: "pre",
    resolveId(specifier, importer) {
      if (!specifier.startsWith("#") || !importer) return;
      const importerPath = importer.split("?")[0]!;
      let directory = path.dirname(importerPath);
      while (directory.startsWith(packagesDir + path.sep)) {
        const manifestPath = path.join(directory, "package.json");
        if (fs.existsSync(manifestPath)) {
          const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
          const target = runtimeTarget(manifest.imports?.[specifier]);
          if (!target?.startsWith("./")) return;
          if (target.startsWith("./dist/") && !importerPath.startsWith(path.join(directory, "dist") + path.sep)) {
            const source = path.join(directory, "src", target.slice("./dist/".length));
            const typescript = source.endsWith(".js") ? source.slice(0, -3) + ".ts" : source;
            if (fs.existsSync(typescript)) return this.resolve(typescript, importer, { skipSelf: true });
          }
          return this.resolve(path.resolve(directory, target), importer, { skipSelf: true });
        }
        directory = path.dirname(directory);
      }
    }
  };
}

function getPackageAliases(): Record<string, string> {
  const packagesDir = path.resolve(__dirname, "packages");
  const rootManifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, "package.json"), "utf8"));
  const workspaces: string[] = rootManifest.workspaces;
  const packages = fs
    .readdirSync(packagesDir, { withFileTypes: true })
    .filter((dirent) => dirent.isDirectory())
    .map((dirent) => dirent.name)
    .filter((pkg) => workspaces.includes("packages/*") || workspaces.includes(`packages/${pkg}`))
    .filter((pkg) => fs.existsSync(path.resolve(packagesDir, pkg, "package.json")));

  const mainAliases: Record<string, string> = {};
  const subpathAliases: Record<string, string> = {};
  const bareMainAliases: Record<string, string> = {};
  const bareSubpathAliases: Record<string, string> = {};

  for (const pkg of packages) {
    const packageJsonPath = path.resolve(packagesDir, pkg, "package.json");
    const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, "utf8")) as {
      exports?: Record<string, unknown>;
      name?: unknown;
    };
    const packageName = typeof packageJson.name === "string" ? packageJson.name : undefined;
    const mainEntryPath = path.resolve(packagesDir, pkg, "src/index.ts");

    // Main export: @poe-code/<name> -> packages/<name>/src/index.ts
    mainAliases[`@poe-code/${pkg}`] = mainEntryPath;
    if (packageName !== undefined) {
      bareMainAliases[packageName] = mainEntryPath;
    }

    for (const subpath of ["cli", "mcp", "sdk"]) {
      const entryPath = path.resolve(packagesDir, pkg, "src", `${subpath}.ts`);
      if (fs.existsSync(entryPath)) {
        subpathAliases[`@poe-code/${pkg}/${subpath}`] = entryPath;
        if (packageName !== undefined) {
          bareSubpathAliases[`${packageName}/${subpath}`] = entryPath;
        }
      }
    }

    // Check for /testing subpath export
    const testingEntryPath = path.resolve(packagesDir, pkg, "src/testing.ts");
    const testingIndexPath = path.resolve(packagesDir, pkg, "src/testing/index.ts");
    const resolvedTestingPath = fs.existsSync(testingEntryPath)
      ? testingEntryPath
      : fs.existsSync(testingIndexPath)
        ? testingIndexPath
        : undefined;
    if (resolvedTestingPath !== undefined) {
      subpathAliases[`@poe-code/${pkg}/testing`] = resolvedTestingPath;
      if (packageName !== undefined) {
        bareSubpathAliases[`${packageName}/testing`] = resolvedTestingPath;
      }
    }

    if (
      typeof packageJson.exports === "object" &&
      packageJson.exports !== null &&
      !Array.isArray(packageJson.exports)
    ) {
      for (const exportKey of Object.keys(packageJson.exports)) {
        if (exportKey === "." || !exportKey.startsWith("./")) {
          continue;
        }

        // Preserve workspace source resolution for standard wildcard subpath exports.
        if (exportKey === "./*") {
          const sourceRoot = path.resolve(packagesDir, pkg, "src");
          for (const filename of fs.readdirSync(sourceRoot, { recursive: true })) {
            if (typeof filename !== "string" || !filename.endsWith(".ts") || filename.endsWith(".test.ts")) continue;
            const subpath = filename.slice(0, -3).split(path.sep).join("/");
            const entryPath = path.join(sourceRoot, filename);
            subpathAliases[`@poe-code/${pkg}/${subpath}`] = entryPath;
            if (packageName !== undefined) bareSubpathAliases[`${packageName}/${subpath}`] = entryPath;
          }
          continue;
        }

        const subpath = exportKey.slice(2);
        const subpathEntryPath = path.resolve(packagesDir, pkg, "src", `${subpath}.ts`);
        const subpathMjsPath = path.resolve(packagesDir, pkg, "src", `${subpath}.mjs`);
        const subpathIndexPath = path.resolve(packagesDir, pkg, "src", subpath, "index.ts");
        const runtime = runtimeTarget(packageJson.exports[exportKey]);
        const runtimeSource = runtime?.startsWith("./dist/")
          ? path.resolve(packagesDir, pkg, "src", runtime.slice("./dist/".length))
          : undefined;
        const runtimeTypescript = runtimeSource?.endsWith(".js")
          ? runtimeSource.slice(0, -3) + ".ts"
          : runtimeSource;
        const resolvedSubpath = fs.existsSync(subpathEntryPath)
          ? subpathEntryPath
          : fs.existsSync(subpathMjsPath)
            ? subpathMjsPath
            : fs.existsSync(subpathIndexPath)
              ? subpathIndexPath
              : runtimeTypescript && fs.existsSync(runtimeTypescript)
                ? runtimeTypescript
                : undefined;

        if (resolvedSubpath === undefined) {
          continue;
        }

        subpathAliases[`@poe-code/${pkg}/${subpath}`] = resolvedSubpath;
        if (packageName !== undefined) {
          bareSubpathAliases[`${packageName}/${subpath}`] = resolvedSubpath;
        }
      }
    }
  }

  // Longer subpaths must precede their parent aliases (including nested exports).
  const aliases = Object.fromEntries(Object.entries({
    "#markdown-reader-filesystem": path.resolve(packagesDir, "markdown-reader/src/default-filesystem.ts"),
    "#cached-resource-filesystem": path.resolve(packagesDir, "cached-resource/src/default-filesystem.ts"),
    "#git-wasm": path.resolve(packagesDir, "safe-bash-command-git/dist/runtime.js"),
    "#safe-bash-zip-aes-crypto": path.resolve(packagesDir, "safe-bash/src/commands/archive/zip/aes-primitives.ts"),
    "#safe-bash-network-platform": path.resolve(packagesDir, "safe-bash/src/commands/network/platform.ts"),
    "poe-code/safe-fs/node/filesystem": path.resolve(packagesDir, "safe-fs/src/node/filesystem.ts"),
    "poe-code/safe-fs/core": path.resolve(packagesDir, "safe-fs/src/core.ts"),
    "poe-code/safe-fs": path.resolve(packagesDir, "safe-fs/src/index.ts"),
    ...bareSubpathAliases,
    ...subpathAliases,
    ...bareMainAliases,
    ...mainAliases
  }).filter(([, target]) => packages.some(pkg => target.startsWith(path.resolve(packagesDir, pkg) + path.sep)))
    .sort(([left], [right]) => right.length - left.length));
  // Published root consumers share the same filesystem authority as the root bundle.
  if (!workspaces.includes("packages/*") && !workspaces.includes("packages/safe-fs")
      && rootManifest.dependencies?.["@poe-platform/safe-fs"]) {
    aliases["@poe-code/safe-fs"] = "@poe-platform/safe-fs";
    aliases["poe-code/safe-fs"] = "@poe-platform/safe-fs";
  }
  if (!workspaces.includes("packages/*") && !workspaces.includes("packages/safe-bash") && !workspaces.includes("packages/safe-bash-contracts")
      && fs.existsSync(path.resolve(__dirname, "node_modules/@poe-platform/safe-bash/package.json"))) {
    aliases["safe-bash-contracts"] = "@poe-platform/safe-bash/contracts";
  }
  aliases["poe-code/config"] = path.resolve(__dirname, "src/config.ts");
  return aliases;
}

export default defineConfig({
  plugins: [rawTextPlugin(), workspaceImportsPlugin()],
  resolve: {
    // Resolve workspace aliases to source; explicit dist imports keep their built runtime.
    alias: getPackageAliases()
  },
  test: {
    server: { deps: { inline: ["@poe-code/agent-harness-tools", "@poe-code/task-list", "toolcraft-design", "@poe-code/agent-spawn"] } },
    testTimeout: 30000,
    hookTimeout: 60000,
    silent: "passed-only",
    reporters: [path.resolve(__dirname, "scripts/vitest-immediate-reporter.mjs")],
    globals: true,
    environment: "node",
    pool: "forks",
    include: [
      "src/**/*.test.ts", // Collocated unit tests
      "tests/helpers/**/*.test.ts", // Test helper tests
      "tests/integration/**/*.test.ts", // Integration tests
      "packages/**/*.test.ts", // Package tests
      "packages/**/*.spec.ts", // Package specs
      "scripts/**/*.test.ts" // Script tests
    ],
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      "packages/safe-bash/**",
      "packages/safe-bash-e2e/**", // Optional on-demand Node E2E suite
      "packages/safe-fs/tests/integration/**", // Explicit native integration routes
      "packages/safe-playwright/**",
      // These workspaces own unit suites and separate opt-in native/public/Worker routes.
      "packages/safe-bash-media-engine/**",
      "packages/remote-execution/**",
      "packages/safe-bash-command-op/src/*.test.ts",
      "packages/safe-bash-pptx-engine/src/*.test.ts",
      "packages/safe-bash-command-wkhtmltopdf/src/*.test.ts",
      "packages/safe-bash-command-exiftool/src/*.test.ts",
      "packages/safe-bash-command-mmdc/src/*.test.ts",
      "packages/safe-bash-command-pdfinfo/src/*.test.ts",
      "packages/safe-bash-command-pdftotext/src/*.test.ts",
      "packages/safe-bash-command-qpdf/src/*.test.ts",
      "packages/safe-bash-command-soffice/src/*.test.ts",
      "packages/safe-bash-command-fmt/src/*.test.ts",
      "packages/safe-bash-command-htmlq/src/*.test.ts",
      "packages/safe-bash-command-xmllint/src/*.test.ts",
      "packages/safe-bash-xml-engine/src/*.test.ts",
      "packages/safe-bash-command-fold/src/*.test.ts",
      "packages/safe-bash-command-csvgrep/src/*.test.ts",
      "packages/safe-bash-command-csvcut/src/*.test.ts",
      "packages/safe-bash-csv-engine/src/*.test.ts",
      "packages/safe-bash-command-dos2unix/src/*.test.ts",
      "packages/safe-bash-line-ending-engine/src/*.test.ts",
      "packages/safe-bash-command-diff3/src/*.test.ts",
      "packages/safe-bash-command-unrtf/src/*.test.ts",
      "packages/safe-bash-command-mmdc/src/*.test.ts",
      "packages/safe-bash-command-pdfinfo/src/*.test.ts",
      "packages/safe-bash-command-pdftotext/src/*.test.ts",
      "packages/safe-bash-command-qpdf/src/*.test.ts",
      "packages/safe-bash-command-soffice/src/*.test.ts",
      "packages/safe-bash-contracts/src/*.test.ts",
      "scripts/**/*.lifecycle.test.ts",
      "**/*.e2e.test.ts" // E2E tests run separately
    ],
    // Keep local native replay checks serial; CI retains its two-worker schedule.
    maxWorkers: process.env.CI ? 2 : 1,
    setupFiles: ["tests/setup.ts"]
  }
});
