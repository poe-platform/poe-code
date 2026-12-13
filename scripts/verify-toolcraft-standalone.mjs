import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { runNpm } from "./npm-command.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const { values } = parseArgs({ options: { tarball: { type: "string", multiple: true } } });

function packPackage(relativeDir, packDir) {
  const result = JSON.parse(
    runNpm(["pack", path.join(repoRoot, relativeDir), "--json", "--pack-destination", packDir], {
      cwd: repoRoot,
      encoding: "utf8"
    })
  );
  return path.join(packDir, result[0].filename);
}

function listTarEntries(tarballPath) {
  return execFileSync("tar", ["-tzf", tarballPath], { encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
}

function readTarJson(tarballPath, entryPath) {
  return JSON.parse(execFileSync("tar", ["-xOzf", tarballPath, entryPath], { encoding: "utf8" }));
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function readWorkspaceManifests() {
  const manifests = new Map();
  const { workspaces } = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  for (const entry of readdirSync(path.join(repoRoot, "packages"), { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    if (!workspaces.includes("packages/*") && !workspaces.includes(`packages/${entry.name}`)) {
      continue;
    }
    const manifestPath = path.join(repoRoot, "packages", entry.name, "package.json");
    if (!existsSync(manifestPath)) {
      continue;
    }
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifests.set(manifest.name, manifest);
  }
  return manifests;
}

function privateVersionsOf(workspaceManifests) {
  return new Map(
    [...workspaceManifests]
      .filter(([, manifest]) => manifest.private === true)
      .map(([name, manifest]) => [name, manifest.version])
  );
}

function assertLockOmitsPrivateIdentities(projectDir, privateWorkspaceVersions) {
  const lock = JSON.parse(readFileSync(path.join(projectDir, "package-lock.json"), "utf8"));
  for (const [lockPath, entry] of Object.entries(lock.packages ?? {})) {
    if (lockPath === "") {
      continue;
    }
    const nameFromPath = lockPath.slice(
      lockPath.lastIndexOf("node_modules/") + "node_modules/".length
    );
    const identity = entry.name ?? nameFromPath;
    assert(
      !(privateWorkspaceVersions.has(identity) && entry.version !== undefined),
      `Expected consumer lock to omit private identity ${identity} at ${lockPath}.`
    );
  }
}

function install(projectDir, installer) {
  writeFileSync(path.join(projectDir, ".npmrc"),
    "registry=https://registry.npmjs.org/\n@poe-platform:registry=https://registry.npmjs.org/\n@poe-code:registry=https://registry.npmjs.org/\n");
  const options = {
    cwd: projectDir, stdio: "inherit",
    env: {
      PATH: process.env.PATH, TMPDIR: packDir,
      NPM_CONFIG_REGISTRY: "https://registry.npmjs.org/",
      NPM_CONFIG_USERCONFIG: path.join(packDir, "empty.npmrc"),
      NPM_CONFIG_GLOBALCONFIG: path.join(packDir, "empty-global.npmrc"),
      NPM_CONFIG_CACHE: path.join(projectDir, "lock-cache"),
      BUN_INSTALL_CACHE_DIR: path.join(projectDir, "bun-cache")
    }
  };
  if (installer === "npm") {
    runNpm(["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"], options);
    runNpm(["ci", "--cache", path.join(projectDir, "fresh-cache"), "--no-audit", "--no-fund"], options);
  } else {
    execFileSync("bun", ["install", "--lockfile-only", "--no-cache"], options);
    execFileSync("bun", ["install", "--frozen-lockfile", "--no-cache"], options);
  }
  // OpenAPI and optional dependencies can introduce cores absent from the SDK consumer.
  const modules = path.join(projectDir, "node_modules");
  for (const entry of readdirSync(modules, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || entry.name !== "package.json") continue;
    const dependency = JSON.parse(readFileSync(path.join(entry.parentPath, entry.name), "utf8"));
    if (dependency.name !== "@poe-platform/safe-fs" && dependency.name !== "@poe-code/safe-fs") continue;
    if (realpathSync(entry.parentPath) !== realpathSync(path.join(modules, "@poe-platform/safe-fs"))) {
      throw new Error("Duplicate SafeFS runtime: " + entry.parentPath);
    }
  }
  return options;
}

function writeConsumerFixture(projectDir, tarballs) {
  const rootManifest = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  const nodeTypes = JSON.parse(readFileSync(path.join(repoRoot, "node_modules/@types/node/package.json"), "utf8"));
  const openApiDocument = {
    openapi: "3.0.3",
    info: { title: "Smoke API", version: "1.0.0" },
    paths: {
      "/pets": {
        get: {
          operationId: "listPets",
          responses: {
            200: {
              description: "ok",
              content: {
                "application/json": {
                  schema: {
                    type: "array",
                    items: {
                      type: "object",
                      properties: {
                        id: { type: "string" },
                        name: { type: "string" }
                      },
                      required: ["id", "name"]
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  };

  writeFileSync(
    path.join(projectDir, "package.json"),
    JSON.stringify({ name: "toolcraft-consumer-smoke", private: true, type: "module",
      dependencies: Object.fromEntries(tarballs.map(tarball =>
        [readTarJson(tarball, "package/package.json").name, `file:${tarball}`])),
      devDependencies: {
      typescript: rootManifest.devDependencies.typescript,
      "@types/node": `https://registry.npmjs.org/@types/node/-/node-${nodeTypes.version}.tgz`
    } }, null, 2) +
      "\n"
  );
  writeFileSync(
    path.join(projectDir, "openapi.json"),
    JSON.stringify(openApiDocument, null, 2) + "\n"
  );
  writeFileSync(
    path.join(projectDir, "tsconfig.json"),
    JSON.stringify(
      {
        compilerOptions: {
          module: "NodeNext",
          moduleResolution: "NodeNext",
          target: "ES2022",
          noEmit: true,
          strict: true,
          types: ["node"]
        },
        include: ["src/**/*.ts"]
      },
      null,
      2
    ) + "\n"
  );
}

function runConsumerSmoke(projectDir) {
  for (const runtime of [process.execPath, "bun"]) {
    execFileSync(
      runtime,
      [
        ...(runtime === process.execPath ? ["--permission", "--allow-fs-read=" + projectDir, "--input-type=module"] : []),
        "--eval",
        [
          'await import("toolcraft");',
          'const toolcraftCli = await import("toolcraft/cli");',
          'if (typeof toolcraftCli.createCLICommandTreeSnapshot !== "function") throw new Error("Missing createCLICommandTreeSnapshot export.");',
          'if (typeof toolcraftCli.renderErrorReport !== "function") throw new Error("Missing renderErrorReport export.");',
          'const { loadToolcraftComposition } = await import("toolcraft/composition");',
          "const composition = await loadToolcraftComposition();",
          'if (composition.schemaVersion !== 1 || !composition.packages.some(({ name }) => name === "toolcraft")) throw new Error("Invalid Toolcraft composition manifest.");',
          'await import("toolcraft/design");',
          'const fileChanges = await import("toolcraft/file-changes");',
          'if (typeof fileChanges.createFileChangeRenderers !== "function") throw new Error("Missing createFileChangeRenderers export.");',
          'await import("toolcraft/agent-defs");',
          'await import("toolcraft/agent-mcp-config");',
          'await import("toolcraft/auth-store");',
          'await import("toolcraft/config-mutations");',
          'await import("toolcraft/frontmatter");',
          'await import("toolcraft/http");',
          'await import("toolcraft/http/hosted-oauth");',
          'await import("toolcraft/mcp");',
          'await import("toolcraft/mcp-proxy");',
          'await import("toolcraft/process-runner");',
          'await import("toolcraft/sdk");',
          'const humanInLoop = await import("toolcraft/human-in-loop");',
          'if (typeof humanInLoop.createHumanInLoop !== "function") throw new Error("Missing createHumanInLoop export.");',
          'if (typeof humanInLoop.osascriptProvider !== "function") throw new Error("Missing osascriptProvider export.");',
          'await import("toolcraft/tiny-mcp-client");'
        ].join("\n")
      ],
      { cwd: projectDir, stdio: "inherit" }
    );
  }

  const generatorPath = path.join(
    projectDir,
    "node_modules",
    "toolcraft-openapi",
    "dist/bin/generate.js"
  );

  execFileSync(process.execPath, ["--permission", "--allow-fs-read=" + projectDir,
    "--allow-fs-write=" + projectDir, generatorPath,
    "--input", "openapi.json", "--output", "src/generated"], {
    cwd: projectDir,
    stdio: "inherit"
  });

  assert(
    existsSync(path.join(projectDir, "src", "generated", "index.ts")),
    "Expected generated index.ts."
  );
  const generatedIndex = readFileSync(
    path.join(projectDir, "src", "generated", "index.ts"),
    "utf8"
  );
  assert(
    generatedIndex.includes('from "toolcraft"'),
    'Expected generated code to import "toolcraft".'
  );

  const generatedCommand = readFileSync(
    path.join(projectDir, "src", "generated", "pets", "list.ts"),
    "utf8"
  );
  assert(
    generatedCommand.includes('from "toolcraft-openapi"'),
    'Expected generated code to import "toolcraft-openapi".'
  );

  mkdirSync(path.join(projectDir, "src"), { recursive: true });
  writeFileSync(
    path.join(projectDir, "src", "file-changes.ts"),
    [
      'import { createFileChangeRenderers } from "toolcraft/file-changes";',
      'import type { FileChange } from "toolcraft";',
      'const changes = [{ kind: "added", path: "flows/morning.json" }] satisfies FileChange[];',
      "createFileChangeRenderers().json?.({ changes }, {} as never);"
    ].join("\n") + "\n"
  );

  // The JavaScript compiler obeys Node's filesystem permissions; the native compiler does not.
  execFileSync(process.execPath, ["--permission", "--allow-fs-read=" + projectDir,
    path.join(projectDir, "node_modules/typescript/bin/tsc6"), "-p", "tsconfig.json"], {
    cwd: projectDir,
    stdio: "inherit"
  });
}

function runOptionalDependencySmoke(projectDir, toolcraftTarball, workspaceManifests) {
  const privateWorkspaceVersions = privateVersionsOf(workspaceManifests);
  writeFileSync(
    path.join(projectDir, "package.json"),
    JSON.stringify(
      {
        name: "toolcraft-optional-consumer-smoke",
        private: true,
        type: "module",
        devDependencies: {
          eslint: "9.39.4"
        },
        optionalDependencies: {
          toolcraft: `file:${toolcraftTarball}`
        }
      },
      null,
      2
    ) + "\n"
  );

  const options = install(projectDir, "npm");
  runNpm(["ls", "--all"], options);
  assertLockOmitsPrivateIdentities(projectDir, privateWorkspaceVersions);

  execFileSync(
    process.execPath,
    [
      "--permission",
      "--allow-fs-read=" + projectDir,
      "--input-type=module",
      "--eval",
      'await import("toolcraft/mcp"); await import("toolcraft/http");'
    ],
    { cwd: projectDir, stdio: "inherit" }
  );
}

const outDir = path.join(repoRoot, "out");
mkdirSync(outDir, { recursive: true });
const packDir = mkdtempSync(path.join(outDir, "toolcraft-pack-"));
const consumerDir = mkdtempSync(path.join(outDir, "toolcraft-consumer-"));
const optionalConsumerDir = mkdtempSync(path.join(outDir, "toolcraft-optional-consumer-"));

try {
  writeFileSync(path.join(packDir, "empty.npmrc"), "");
  const archives = values.tarball
    ? values.tarball.map(tarball => path.resolve(tarball))
    : ["toolcraft", "toolcraft-schema", "toolcraft-openapi"].map(name => packPackage(`packages/${name}`, packDir));
  const byName = new Map(archives.map(tarball => [readTarJson(tarball, "package/package.json").name, tarball]));
  const tarballs = {
    agentKit: byName.get("toolcraft"),
    agentKitSchema: byName.get("toolcraft-schema"),
    agentKitOpenApi: byName.get("toolcraft-openapi")
  };
  assert(archives.length === 3 && Object.values(tarballs).every(Boolean),
    "Expected exactly one tarball for toolcraft, toolcraft-schema and toolcraft-openapi.");

  const toolcraftPackageJson = readTarJson(tarballs.agentKit, "package/package.json");
  const toolcraftComposition = readTarJson(tarballs.agentKit, "package/composition.json");
  const toolcraftSchemaPackageJson = readTarJson(tarballs.agentKitSchema, "package/package.json");
  assert(toolcraftPackageJson.license === "MIT", "Expected toolcraft to declare the MIT license.");
  assert(
    toolcraftSchemaPackageJson.license === "MIT",
    "Expected toolcraft-schema to declare the MIT license."
  );
  const sourceManifest = JSON.parse(readFileSync(path.join(repoRoot, "packages/toolcraft/package.json"), "utf8"));
  const bundledRuntimeDependencies = sourceManifest.bundleDependencies;
  assert(!toolcraftPackageJson.bundleDependencies && !toolcraftPackageJson.bundledDependencies,
    "Expected embedded runtime files without registry bundle metadata.");
  assert(
    toolcraftPackageJson.toolcraftComposition === "./composition.json",
    "Expected toolcraft to advertise its composition manifest."
  );
  assert(toolcraftComposition.schemaVersion === 1, "Expected composition schema version 1.");
  assert(
    Array.isArray(bundledRuntimeDependencies) && bundledRuntimeDependencies.length > 0,
    "Expected toolcraft to declare bundled runtime dependencies."
  );
  const packAssertions = [
    {
      tarball: tarballs.agentKit,
      requiredEntries: [
        "package/dist/index.js",
        "package/dist/cli.js",
        "package/dist/design.js",
        "package/dist/file-change-renderer.js",
        "package/dist/http.js",
        "package/composition.json",
        "package/LICENSE",
        ...bundledRuntimeDependencies.map(
          (dependencyName) => `package/dist/node_modules/${dependencyName}/package.json`
        )
      ]
    },
    {
      tarball: tarballs.agentKitSchema,
      requiredEntries: ["package/dist/index.js", "package/LICENSE"]
    },
    {
      tarball: tarballs.agentKitOpenApi,
      requiredEntries: [
        "package/dist/index.js",
        "package/dist/bin/generate.js",
        "package/dist/node_modules/toolcraft-design/package.json"
      ]
    }
  ];

  for (const { tarball, requiredEntries } of packAssertions) {
    const entries = new Set(listTarEntries(tarball));
    for (const requiredEntry of requiredEntries) {
      assert(
        entries.has(requiredEntry),
        `Expected ${path.basename(tarball)} to include ${requiredEntry}.`
      );
    }
  }

  const workspaceManifests = readWorkspaceManifests();
  const privateWorkspaceVersions = privateVersionsOf(workspaceManifests);

  for (const dependencyName of bundledRuntimeDependencies) {
    const bundledPackagePath = `package/dist/node_modules/${dependencyName}`;
    const bundledPackageJson = readTarJson(tarballs.agentKit, `${bundledPackagePath}/package.json`);
    assert(
      typeof bundledPackageJson.license === "string" && bundledPackageJson.license.length > 0,
      `Expected bundled ${dependencyName} to declare a license.`
    );
    assert(!toolcraftPackageJson.optionalDependencies?.[dependencyName] &&
      !toolcraftPackageJson.dependencies?.[dependencyName],
    `Expected bundled ${dependencyName} not to request a registry package.`);
    const dependencySpecifier = sourceManifest.optionalDependencies?.[dependencyName] ??
      sourceManifest.dependencies?.[dependencyName];
    assert(
      dependencySpecifier,
      `Expected bundled ${dependencyName} to be declared as a runtime dependency.`
    );
    if (privateWorkspaceVersions.has(dependencyName)) {
      assert(
        bundledPackageJson.name === undefined && bundledPackageJson.version === undefined,
        `Expected bundled private ${dependencyName} to omit its registry identity.`
      );
    } else {
      const registryName = dependencySpecifier.startsWith("npm:")
        ? dependencySpecifier.slice(4, dependencySpecifier.lastIndexOf("@"))
        : dependencyName;
      assert(
        bundledPackageJson.name === registryName,
        `Expected bundled public ${dependencyName} to keep its registry identity.`
      );
    }
  }

  const expectedTinyHttpVersion = process.env.EXPECTED_TINY_HTTP_MCP_SERVER_VERSION;
  assert(
    toolcraftComposition.packages.some((entry) =>
      entry.name === "toolcraft" && entry.version === toolcraftPackageJson.version),
    "Expected composition to include the exact toolcraft version."
  );
  for (const dependencyName of bundledRuntimeDependencies) {
    const bundledPackageJson = readTarJson(
      tarballs.agentKit,
      `package/dist/node_modules/${dependencyName}/package.json`
    );
    const expectedVersion =
      privateWorkspaceVersions.get(dependencyName) ?? bundledPackageJson.version;
    const compositionPackage = toolcraftComposition.packages.find((entry) =>
      entry.name === (bundledPackageJson.name ?? dependencyName) && entry.version === expectedVersion);
    assert(
      compositionPackage !== undefined,
      `Expected composition to include exact version for ${dependencyName}.`
    );
    assert(
      compositionPackage?.license === bundledPackageJson.license,
      `Expected composition to include the license for ${dependencyName}.`
    );
  }
  if (expectedTinyHttpVersion !== undefined) {
    const bundledTinyHttpPackageJson = readTarJson(
      tarballs.agentKit,
      "package/dist/node_modules/tiny-http-mcp-server/package.json"
    );
    assert(
      bundledTinyHttpPackageJson.version === expectedTinyHttpVersion,
      `Expected bundled tiny-http-mcp-server version ${expectedTinyHttpVersion}.`
    );
    assert(
      toolcraftComposition.packages.some((entry) =>
        entry.name === "tiny-http-mcp-server" && entry.version === expectedTinyHttpVersion),
      `Expected composition to report tiny-http-mcp-server version ${expectedTinyHttpVersion}.`
    );
  }

  for (const installer of ["npm", "bun"]) {
    const projectDir = path.join(consumerDir, installer);
    mkdirSync(projectDir);
    // A direct schema dependency would mask undeclared imports in OpenAPI.
    writeConsumerFixture(projectDir, [tarballs.agentKit, tarballs.agentKitOpenApi]);
    install(projectDir, installer);
    runConsumerSmoke(projectDir);

    // Qualify the standalone schema archive without hiding undeclared OpenAPI imports.
    const schemaDir = path.join(consumerDir, installer + "-schema");
    mkdirSync(schemaDir);
    writeFileSync(path.join(schemaDir, "package.json"), JSON.stringify({
      private: true, type: "module",
      dependencies: { "toolcraft-schema": "file:" + tarballs.agentKitSchema },
      devDependencies: JSON.parse(readFileSync(path.join(projectDir, "package.json"), "utf8")).devDependencies
    }));
    writeFileSync(path.join(schemaDir, "schema-consumer.mts"), `
import assert from "node:assert/strict";
import { S, validate, toJsonSchema, type Static } from "toolcraft-schema";
const schema = S.Object({ path: S.String(), recursive: S.Optional(S.Boolean()) });
const input: Static<typeof schema> = { path: "/file" };
const filename: string = input.path;
assert.equal(filename, "/file");
assert.deepEqual(validate(schema, input), { ok: true, value: input });
assert.equal(validate(schema, { path: 42 }).ok, false);
assert.deepEqual(toJsonSchema(schema).required, ["path"]);
const standard = await schema["~standard"].validate(input);
assert.ok(!standard.issues);
assert.deepEqual(standard.value, input);
`);
    install(schemaDir, installer);
    execFileSync(process.execPath, ["--permission", "--allow-fs-read=" + schemaDir,
      "--allow-fs-write=" + schemaDir, path.join(schemaDir, "node_modules/typescript/bin/tsc6"),
      "--module", "NodeNext", "--target", "ES2022", "--strict", "--noEmitOnError",
      "--types", "node", "schema-consumer.mts"], { cwd: schemaDir, stdio: "inherit" });
    for (const runtime of [process.execPath, "bun"]) {
      execFileSync(runtime, [
        ...(runtime === process.execPath ? ["--permission", "--allow-fs-read=" + schemaDir] : []),
        path.join(schemaDir, "schema-consumer.mjs")
      ], { cwd: schemaDir, stdio: "inherit" });
    }
  }
  runOptionalDependencySmoke(optionalConsumerDir, tarballs.agentKit, workspaceManifests);

  console.log("toolcraft standalone publish smoke passed.");
} finally {
  rmSync(packDir, { recursive: true, force: true });
  rmSync(consumerDir, { recursive: true, force: true });
  rmSync(optionalConsumerDir, { recursive: true, force: true });
}
