import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { runNpm } from "./npm-command.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { values } = parseArgs({ options: { tarball: { type: "string" } } });
const outDir = path.join(repoRoot, "out");
mkdirSync(outDir, { recursive: true });
const fixtureRoot = mkdtempSync(path.join(outDir, "toolcraft-published-sdk-types-"));
const packDir = path.join(fixtureRoot, "packs");

function compile(cwd, args) {
  // Use the installed JavaScript compiler so filesystem permissions hide the checkout.
  execFileSync(process.execPath, ["--permission", "--allow-fs-read=" + cwd,
    "--allow-fs-write=" + cwd, path.join(cwd, "node_modules/typescript/bin/tsc6"), ...args],
  { cwd, encoding: "utf8", stdio: "inherit" });
}

function install(cwd, installer) {
  writeFileSync(path.join(cwd, ".npmrc"),
    "registry=https://registry.npmjs.org/\n@poe-platform:registry=https://registry.npmjs.org/\n@poe-code:registry=https://registry.npmjs.org/\n");
  const options = {
    cwd, stdio: "inherit",
    env: {
      PATH: process.env.PATH, TMPDIR: fixtureRoot,
      NPM_CONFIG_REGISTRY: "https://registry.npmjs.org/",
      NPM_CONFIG_USERCONFIG: path.join(fixtureRoot, "empty.npmrc"),
      NPM_CONFIG_GLOBALCONFIG: path.join(fixtureRoot, "empty-global.npmrc"),
      NPM_CONFIG_CACHE: path.join(cwd, "lock-cache"),
      BUN_INSTALL_CACHE_DIR: path.join(cwd, "bun-cache")
    }
  };
  if (installer === "npm") {
    execFileSync("npm", ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"], options);
    execFileSync("npm", ["ci", "--cache", path.join(cwd, "fresh-cache"), "--no-audit", "--no-fund"], options);
  } else {
    execFileSync("bun", ["install", "--lockfile-only", "--no-cache"], options);
    execFileSync("bun", ["install", "--frozen-lockfile", "--no-cache"], options);
  }
  // Public imports and declarations cannot reveal unused bundled filesystem cores.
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
}

function writeJson(filePath, value) {
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function pack(packageDir) {
  const output = runNpm(
    ["pack", packageDir, "--pack-destination", packDir, "--json"],
    { cwd: repoRoot, encoding: "utf8", env: { ...process.env,
      TMPDIR: fixtureRoot, NPM_CONFIG_CACHE: path.join(fixtureRoot, "pack-cache") } }
  );
  const [{ filename }] = JSON.parse(output);
  return path.join(packDir, filename);
}

try {
  mkdirSync(packDir, { recursive: true });
  writeFileSync(path.join(fixtureRoot, "empty.npmrc"), "");
  const toolcraftTarball = values.tarball ? path.resolve(values.tarball) : pack(path.join(repoRoot, "packages", "toolcraft"));
  const manifest = JSON.parse(execFileSync("tar", ["-xOzf", toolcraftTarball, "package/package.json"], { encoding: "utf8" }));
  const rootManifest = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  const nodeTypes = JSON.parse(readFileSync(path.join(repoRoot, "node_modules/@types/node/package.json"), "utf8"));
  const devDependencies = {
    typescript: rootManifest.devDependencies.typescript,
    "@types/node": `https://registry.npmjs.org/@types/node/-/node-${nodeTypes.version}.tgz`
  };
  for (const installer of ["npm", "bun"]) {
    const producerDir = path.join(fixtureRoot, installer, "producer");
    const consumerDir = path.join(fixtureRoot, installer, "consumer");
    mkdirSync(path.join(producerDir, "src"), { recursive: true });
    mkdirSync(consumerDir, { recursive: true });

    writeJson(path.join(producerDir, "package.json"), {
      name: "toolcraft-sdk-types-producer",
      version: "1.0.0",
      type: "module",
      main: "dist/index.js",
      types: "dist/index.d.ts",
      files: ["dist"],
      devDependencies,
      dependencies: {
        ...manifest.peerDependencies,
        toolcraft: `file:${toolcraftTarball}`
      }
    });
    writeJson(path.join(producerDir, "tsconfig.json"), {
      compilerOptions: {
        strict: true,
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        declaration: true,
        outDir: "dist",
        rootDir: "src",
        types: ["node"]
      },
      include: ["src"]
    });
    writeFileSync(
      path.join(producerDir, "src", "index.ts"),
      `import { asMCPResult, defineCommand, defineGroup, S } from "toolcraft";
export { readFileIfExists } from "toolcraft/config-mutations";

const lint = defineCommand({
  name: "lint",
  params: S.Object({ root: S.Optional(S.String()) }),
  handler: async () => ({ files: 1 }),
});

const upstream = defineCommand({
  name: "upstream",
  params: S.Object({}),
  handler: () => asMCPResult({
    content: [{ type: "text", text: "upstream text" }],
    structuredContent: { id: "one" },
    _meta: { trace: "request" },
  }),
  render: { json: (result) => ({ id: result.structuredContent.id, trace: result._meta.trace }) },
});

const inspect = defineCommand({
  name: "inspect",
  scope: ["mcp"],
  params: S.Object({
    metadata: S.Record(S.String()),
    payload: S.Json(),
  }),
  handler: async () => ({ ok: true }),
});

export const root = defineGroup({
  name: "example",
  scope: ["cli", "mcp", "sdk"],
  children: [lint, inspect, upstream] as const,
});
`,
      "utf8"
    );

    install(producerDir, installer);
    compile(producerDir, ["-p", "tsconfig.json"]);
    const producerDeclaration = readFileSync(path.join(producerDir, "dist", "index.d.ts"), "utf8");
    if (!producerDeclaration.includes("files: number")) {
      throw new Error("Expected producer declaration to preserve the command result type.");
    }
    if (producerDeclaration.includes("toolcraft-schema")) {
      throw new Error(
        `Expected producer declaration to reference schema types through Toolcraft.\n${producerDeclaration}`
      );
    }
    const producerTarball = pack(producerDir);

    writeJson(path.join(consumerDir, "package.json"), {
      name: "toolcraft-sdk-types-consumer",
      private: true,
      type: "module",
      devDependencies,
      dependencies: {
        ...manifest.peerDependencies,
        toolcraft: `file:${toolcraftTarball}`,
        "toolcraft-sdk-types-producer": `file:${producerTarball}`
      }
    });
    writeJson(path.join(consumerDir, "tsconfig.json"), {
      compilerOptions: {
        strict: true,
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        noEmitOnError: true,
        types: ["node"]
      },
      include: ["consumer.ts"]
    });
    writeFileSync(
      path.join(consumerDir, "consumer.ts"),
      `import assert from "node:assert/strict";
import { cloneCommandNode, type ValidationOptions } from "toolcraft";
import { createSDK } from "toolcraft/sdk";
import { S, validate } from "toolcraft/schema";
import { disposeMcpProxies } from "toolcraft/mcp-proxy";
import { root, readFileIfExists } from "toolcraft-sdk-types-producer";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile, removeFusePath } from "@poe-platform/safe-fs/core";

const sdk = createSDK(cloneCommandNode(root));
const validationOptions: ValidationOptions = { defaults: "none" };
const validation = validate(S.Object({ count: S.Optional(S.Number({ default: 2 })) }), {}, validationOptions);
void validation;
if (false) {
  // @ts-expect-error root must be a string
  sdk.lint({ root: 42 });
}
const result = await sdk.lint({ root: "." });
const files: number = result.files;
assert.equal(files, 1);
const upstream = await sdk.upstream({});
const id: string = upstream.structuredContent.id;
const trace: string = upstream._meta.trace;
const contentType: "text" = upstream.content[0]!.type;
void [id, trace, contentType];
const disposed: Promise<void> = disposeMcpProxies(root);
await disposed;

const fs = createMemoryFuseFileSystem();
try {
  await writeFuseFile(fs, "/config.json", new TextEncoder().encode("installed FUSE"));
  assert.equal(await readFileIfExists(fs, "/config.json"), "installed FUSE");
  await removeFusePath(fs, "/config.json");
  assert.equal(await readFileIfExists(fs, "/config.json"), null);
  await writeFuseFile(fs, "/caller-owned", new TextEncoder().encode("still usable"));
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/caller-owned")), "still usable");
} finally {
  await fs.destroy();
}
`,
      "utf8"
    );

    install(consumerDir, installer);
    for (const exactOptionalPropertyTypes of ["false", "true"]) {
      compile(consumerDir, ["-p", "tsconfig.json", "--exactOptionalPropertyTypes", exactOptionalPropertyTypes]);
    }
    execFileSync(process.execPath, ["--permission", "--allow-fs-read=" + consumerDir,
      path.join(consumerDir, "consumer.js")], { cwd: consumerDir, stdio: "inherit" });
    execFileSync("bun", [path.join(consumerDir, "consumer.js")], { cwd: consumerDir, stdio: "inherit" });

    writeJson(path.join(consumerDir, "tsconfig.declaration.json"), {
      compilerOptions: {
        strict: false,
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        declaration: true,
        emitDeclarationOnly: true,
        outDir: "declaration-dist",
        types: ["node"]
      },
      include: ["consumer-declaration.ts"]
    });
    writeFileSync(
      path.join(consumerDir, "consumer-declaration.ts"),
      `import { cloneCommandNode } from "toolcraft";
import { createSDK } from "toolcraft/sdk";
import { root } from "toolcraft-sdk-types-producer";

const sdk = createSDK(cloneCommandNode(root));
export const result = sdk.lint({ root: "." });
export const upstreamResult = sdk.upstream({});
`,
      "utf8"
    );
    compile(consumerDir, ["-p", "tsconfig.declaration.json"]);
    const consumerDeclaration = readFileSync(
      path.join(consumerDir, "declaration-dist", "consumer-declaration.d.ts"),
      "utf8"
    );
    if (!consumerDeclaration.includes("files: number")) {
      throw new Error(
        `Expected consumer declaration to preserve the handler result type.\n${consumerDeclaration}`
      );
    }
    if (consumerDeclaration.includes("HumanInLoopPending")) {
      throw new Error("Command without human-in-loop mode inferred HumanInLoopPending.");
    }

    console.log(`toolcraft published SDK type smoke passed (${installer}).`);
  }
} finally {
  rmSync(fixtureRoot, { recursive: true, force: true });
}
