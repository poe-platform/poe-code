import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "vitest";
import { fileURLToPath } from "node:url";
import { createFsFromVolume, Volume } from "memfs";
import ts from "typescript";
import { loadBoundaries } from "../packages/safe-bash/scripts/integration-inputs.mjs";
import { readRegularInput } from "../packages/safe-bash/scripts/typecheck-integration-inputs.mjs";
import { createPeerBinding } from "../packages/safe-bash/scripts/typecheck-consumers.mjs";
import { assertTypeOrigins, cleanEnvironment, digest, inspectCommittedCandidate, packagePrefix, readArchive, resolveTools } from "../packages/safe-bash/tests/integration/s3-http-exports/committed-archive.mjs";
import * as distChecks from "../packages/safe-bash/tests/integration/s3-http-exports/committed-archive.mjs";
import { assertSnapshotInputs, verifyCommittedExports } from "../packages/safe-bash/tests/integration/s3-http-exports/verify.mjs";
import * as verifier from "../packages/safe-bash/tests/integration/s3-http-exports/verify.mjs";

const authority = fileURLToPath(new URL("../packages/safe-bash", import.meta.url));
const boundaries = loadBoundaries(authority);

// Synthetic inputs for the historical archive verifier. Live standalone package
// metadata has a different dependency and peer contract.
function archiveManifestFixture() {
  return {
    name: "@poe-platform/safe-bash", version: "0.0.0-synthetic", private: true, type: "module", engines: { node: ">=22" },
    dependencies: { "@noble/ciphers": "2.4.0", "@noble/hashes": "2.4.0", "@poe-code/office-package": "*" },
    devDependencies: { "poe-code": "file:../.." },
    peerDependencies: { "poe-code": ">=13.0.0", yaml: "2.9.0", "@poe-platform/tesseract": "^0.1.0" },
    peerDependenciesMeta: { yaml: { optional: true }, "@poe-platform/tesseract": { optional: true } },
    poeCode: { integration: { peerProfile: "checkout-root" } },
    exports: {
      ".": { types: { workerd: "./dist/core.d.ts", browser: "./dist/core.d.ts", default: "./dist/index.d.ts" }, workerd: "./dist/core.browser.js", browser: "./dist/core.browser.js", import: "./dist/index.js" },
      "./fs/s3": { types: "./dist/fs/s3/index.d.ts", import: "./dist/fs/s3/index.js" },
      "./fs/s3/http": { types: "./dist/fs/s3/http/index.d.ts", import: "./dist/fs/s3/http/index.js" },
    },
    scripts: { build: "node ../../scripts/guard-package-dist.mjs && rm -rf dist/opt-in && node scripts/integration-inputs.mjs && node scripts/build.mjs" },
    files: [
      "dist", "!dist/optional.js", "!dist/optional.js.map", "!dist/optional.d.ts", "!dist/optional.d.ts.map",
      "!dist/commands/cmp", "!dist/commands/dd", "!dist/commands/install", "!dist/commands/truncate", "!dist/commands/yes",
      "!dist/commands/yq/expression.js",
      ...["js", "js.map", "d.ts", "d.ts.map"].map(extension => `!dist/commands/yq/comments.${extension}`),
      ...["js.map", "d.ts", "d.ts.map"].map(extension => `!dist/commands/yq/expression.${extension}`),
      ...["nodes", "evaluate", "native-work", "native-limits", "inplace", "arguments", "mike", "formats", "native-encoder", "unicode-breaks", "timestamp", "timestamp-arithmetic"]
        .flatMap(name => ["js", "js.map", "d.ts", "d.ts.map"].map(extension => `!dist/commands/yq/${name}.${extension}`)),
      "!dist/fs/devices", "!dist/shell/extensions/arrays", "!dist/shell/extensions/trap", "!dist/opt-in",
      ...["js", "js.map", "d.ts", "d.ts.map"].map(extension => `!dist/commands/op/op.test.${extension}`), "!dist/optional",
    ],
  };
}
// Resolve Apple's developer-tool launcher once, before synthetic HOME/TMPDIR
// directories force it to repeat discovery for every fixture Git operation.
const fixtureGit = process.platform === "darwin"
  ? realpathSync(execFileSync("/usr/bin/xcrun", ["--find", "git"], { encoding: "utf8", timeout: 10000 }).trim())
  : "/usr/bin/git";

test("committed compiler tools explicitly bind the semver runtime dependency", () => {
  const tools = resolveTools();
  assert.ok(tools.packages.semver, "compiler semver must be staged, never resolved from an ancestor");
  const metadata = readRegularInput(tools.packages.semver, "package.json", 100000);
  assert.equal(JSON.parse(metadata).name, "semver");
  assert.equal(tools.identities.semver.manifestSha256, digest(metadata));
});

test("historical shell facade inventory authenticates canonical contracts and rejects extra or changed routes", () => {
  const manifest = JSON.parse(readRegularInput(authority, "package.json", 300000));
  const root = { exports: {
  "./safe-bash": {
    "types": {
      "workerd": "./dist/types/safe-bash/core.d.ts",
      "browser": "./dist/types/safe-bash/core.d.ts",
      "default": "./dist/safe-bash.d.ts"
    },
    "workerd": "./packages/safe-bash/dist/core.browser.js",
    "browser": "./packages/safe-bash/dist/core.browser.js",
    "node": "./dist/safe-bash.js",
    "default": "./dist/safe-bash.js"
  },
  "./safe-bash/commands/media": {
    "types": "./dist/safe-bash-media.d.ts",
    "workerd": "./packages/safe-bash/dist/commands/media/index.browser.js",
    "browser": "./packages/safe-bash/dist/commands/media/index.browser.js",
    "node": "./dist/safe-bash-media.js",
    "default": "./dist/safe-bash-media.js"
  },
  "./safe-bash/pdf-ast": {
    "types": "./dist/types/pdf-ast/index.d.ts",
    "import": "./dist/pdf-ast.js"
  },
  "./safe-bash/image-ast": {
    "types": "./dist/types/image-ast/index.d.ts",
    "import": "./dist/image-ast.js"
  },
  "./safe-bash/sharp": {
    "types": "./dist/types/image-ast/index.d.ts",
    "import": "./dist/image-ast.js"
  },
  "./safe-bash/contracts": {
    "types": "./dist/types/safe-bash-contracts/index.d.ts",
    "import": "./dist/shared/safe-bash-contracts/index.js"
  },
  "./safe-bash/contracts/*": {
    "types": "./dist/types/safe-bash-contracts/*.d.ts",
    "import": "./dist/shared/safe-bash-contracts/*.js"
  },
  "./safe-bash/spreadsheet-ast": {
    "types": "./dist/types/spreadsheet-ast/index.d.ts",
    "import": "./dist/ssconvert/ast.js"
  },
  "./safe-bash/shell": {
    "types": "./dist/types/safe-bash/shell-entry.d.ts",
    "workerd": "./packages/safe-bash/dist/shell-entry.browser.js",
    "browser": "./packages/safe-bash/dist/shell-entry.browser.js",
    "import": "./dist/safe-bash-shell.js"
  },
  "./safe-bash/full": {
    "types": {
      "workerd": "./dist/types/safe-bash/core.d.ts",
      "browser": "./dist/types/safe-bash/core.d.ts",
      "default": "./dist/safe-bash.d.ts"
    },
    "workerd": "./packages/safe-bash/dist/core.browser.js",
    "browser": "./packages/safe-bash/dist/core.browser.js",
    "node": "./dist/safe-bash-full.js",
    "import": "./dist/safe-bash-full.js",
    "default": "./dist/safe-bash-full.js"
  },
  "./safe-bash/registry": {
    "types": "./dist/types/safe-bash/registry-entry.d.ts",
    "workerd": "./packages/safe-bash/dist/registry-entry.browser.js",
    "browser": "./packages/safe-bash/dist/registry-entry.browser.js",
    "import": "./dist/safe-bash-registry.js"
  },
  "./safe-bash/commands/ffprobe": {
    "types": "./dist/types/safe-bash/commands/ffprobe/index.d.ts",
    "import": "./packages/safe-bash/dist/commands/ffprobe/index.browser.js"
  },
  "./safe-bash/commands/sox": {
    "types": "./dist/types/safe-bash/commands/sox/index.d.ts",
    "import": "./packages/safe-bash/dist/commands/sox/index.browser.js"
  },
  "./safe-bash/commands/soxi": {
    "types": "./dist/types/safe-bash/commands/soxi/index.d.ts",
    "import": "./packages/safe-bash/dist/commands/soxi/index.browser.js"
  },
  "./safe-bash/commands/audio": {
    "types": "./dist/types/safe-bash/commands/audio/index.d.ts",
    "import": "./packages/safe-bash/dist/commands/audio/index.browser.js"
  },
  "./safe-bash/audio-ast": {
    "types": "./dist/types/safe-bash/audio-ast.d.ts",
    "import": "./packages/safe-bash/dist/audio-ast.browser.js"
  },
  "./safe-bash/ts-ast": {
    "types": "./dist/types/safe-bash/ts-ast.d.ts",
    "import": "./packages/safe-bash/dist/ts-ast.browser.js"
  },
  "./safe-bash/ast-grep": {
    "types": "./dist/types/safe-bash/ast-grep.d.ts",
    "import": "./packages/safe-bash/dist/ast-grep.browser.js"
  },
  "./safe-bash/commands/ast-grep": {
    "types": "./dist/types/safe-bash/commands/ast-grep/index.d.ts",
    "import": "./packages/safe-bash/dist/commands/ast-grep/index.browser.js"
  },
  "./safe-bash/graphviz": {
    "types": "./dist/types/safe-bash/commands/graphviz/index.d.ts",
    "import": "./packages/safe-bash/dist/commands/graphviz/index.browser.js"
  }
} };
  assert.doesNotThrow(() => distChecks.assertRootShellExports(manifest, root));
  const changed = structuredClone(root);
  changed.exports["./safe-bash/contracts"].import = "./dist/unapproved.js";
  assert.throws(() => distChecks.assertRootShellExports(manifest, changed), /inventory/);
  const privatePdf = structuredClone(root);
  privatePdf.exports["./safe-bash/pdf-ast"].import = "./packages/pdf-ast/dist/index.js";
  assert.throws(() => distChecks.assertRootShellExports(manifest, privatePdf), /inventory/);
  const extra = structuredClone(root);
  extra.exports["./safe-bash/unapproved"] = { import: "./dist/unapproved.js" };
  assert.throws(() => distChecks.assertRootShellExports(manifest, extra), /inventory/);
});

test("mirrored shell exports retain canonical shared contracts", () => {
  const manifest = JSON.parse(readRegularInput(authority, "package.json", 300000));
  const root = JSON.parse(readRegularInput(resolve(authority, "../.."), "package.json", 300000));
  root.exports = Object.fromEntries(Object.entries(manifest.exports).map(([path, target]) => [path === "." ? "./safe-bash" : `./safe-bash${path.slice(1)}`, distChecks.mirrorArchiveExportTargets(target)]));
  root.exports["./safe-bash/commands/pandoc"].import = "./packages/safe-bash-command-pandoc/dist/public/command.js";
  root.exports["./safe-bash/contracts"].types = "./packages/safe-bash-contracts/dist/index.d.ts";
  root.exports["./safe-bash/contracts"].import = "./packages/safe-bash-contracts/dist/index.js";
  assert.doesNotThrow(() => distChecks.assertRootShellExports(manifest, root));
  root.exports["./safe-bash/contracts"].import = "./dist/unapproved.js";
  assert.throws(() => distChecks.assertRootShellExports(manifest, root), /root export mismatch/);
});

test("committed workspace build metadata is authenticated with the source archive", (context) => {
  let candidate;
  try {
    candidate = inspectCommittedCandidate(resolve(authority, "../.."), process.env.S3_HTTP_EXPORTS_REVISION ?? "HEAD", resolve(authority, "../../out"));
  } catch (error) {
    if (process.env.S3_HTTP_EXPORTS_REVISION === undefined && error instanceof assert.AssertionError &&
        error.message.startsWith("committed build input differs from reviewed authority: ")) {
      context.skip("Default HEAD does not contain the reviewed build authority; committed metadata qualification remains unverified");
      return;
    }
    throw error;
  }
  const names = new Set(["safe-bash-command-pandoc", "safe-bash-pdf-engine", ...Object.keys(candidate.manifest.poeCode.integration.privateWorkspaces)]);
  for (const name of names) {
    const path = `${candidate.lock.packages[`node_modules/${name}`].resolved}/package.json`;
    assert.ok(candidate.blobReads.includes(path), `missing committed build metadata: ${path}`);
    assert.equal(JSON.parse(candidate.files.get(path)).name, name);
  }
});

function workspacePrerequisiteFixture() {
  const implementation = { name: "safe-bash-command-fmt", version: "0.0.1", private: true, type: "module", dependencies: {}, devDependencies: { "safe-bash-contracts": "*" }, exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } } };
  const contracts = { name: "safe-bash-contracts", version: "0.0.1", private: true, type: "module", dependencies: {}, devDependencies: {}, exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } } };
  const manifest = { devDependencies: { [implementation.name]: "*" }, poeCode: { integration: { privateWorkspaces: {
    [implementation.name]: { version: implementation.version, dependencies: implementation.dependencies, devDependencies: implementation.devDependencies },
  } } } };
  const lock = { packages: {} }, files = new Map();
  for (const metadata of [implementation, contracts]) {
    const directory = `packages/${metadata.name}`;
    files.set(`${directory}/package.json`, Buffer.from(JSON.stringify(metadata)));
    lock.packages[`node_modules/${metadata.name}`] = { link: true, resolved: directory };
    lock.packages[directory] = { version: metadata.version, dependencies: structuredClone(metadata.dependencies), devDependencies: structuredClone(metadata.devDependencies) };
  }
  const reads = [];
  const read = paths => { reads.push(...paths); return new Map(paths.map(path => [path, files.get(path)])); };
  return { manifest, lock, files, read, reads };
}

test("workspace prerequisites capture the declared transitive metadata graph as owned bytes", () => {
  const fixture = workspacePrerequisiteFixture();
  fixture.lock.packages["node_modules/unrelated"] = { link: true, resolved: "packages/unrelated" };
  const captured = distChecks.captureWorkspaceMetadata(fixture.manifest, fixture.lock, fixture.read);
  assert.deepEqual([...captured.keys()], [...fixture.files.keys()]);
  assert.deepEqual(fixture.reads, [...fixture.files.keys()]);
  fixture.files.values().next().value.fill(0);
  assert.equal(JSON.parse(captured.values().next().value).name, "safe-bash-command-fmt");
});

function optionalPeerFixture() {
  const fixture = workspacePrerequisiteFixture();
  const name = "safe-bash-command-fmt", path = `packages/${name}/package.json`;
  const metadata = JSON.parse(fixture.files.get(path));
  metadata.peerDependencies = { yaml: "2.9.0" };
  metadata.peerDependenciesMeta = { yaml: { optional: true } };
  const profile = fixture.manifest.poeCode.integration.privateWorkspaces[name];
  for (const field of ["peerDependencies", "peerDependenciesMeta"]) {
    profile[field] = structuredClone(metadata[field]);
    fixture.manifest[field] = structuredClone(metadata[field]);
    fixture.lock.packages[`packages/${name}`][field] = structuredClone(metadata[field]);
  }
  fixture.files.set(path, Buffer.from(JSON.stringify(metadata)));
  return fixture;
}

test("workspace prerequisites authenticate explicitly bound optional peers", () => {
  const fixture = optionalPeerFixture();
  const captured = distChecks.captureWorkspaceMetadata(fixture.manifest, fixture.lock, fixture.read);
  assert.deepEqual([...captured.keys()], [...fixture.files.keys()]);
  const path = "packages/safe-bash-command-fmt/package.json";
  assert.deepEqual(JSON.parse(captured.get(path)), JSON.parse(fixture.files.get(path)));
});

test("workspace prerequisites capture linked optional peer metadata", () => {
  const fixture = optionalPeerFixture();
  const metadata = { name: "yaml", version: "2.9.0", type: "module", dependencies: {}, devDependencies: {} };
  fixture.files.set("packages/yaml/package.json", Buffer.from(JSON.stringify(metadata)));
  fixture.lock.packages["node_modules/yaml"] = { link: true, resolved: "packages/yaml" };
  fixture.lock.packages["packages/yaml"] = { version: metadata.version, dependencies: {}, devDependencies: {} };
  const captured = distChecks.captureWorkspaceMetadata(fixture.manifest, fixture.lock, fixture.read);
  assert.deepEqual([...captured.keys()], [...fixture.files.keys()]);
  assert.ok(fixture.reads.includes("packages/yaml/package.json"));
});

for (const defect of ["undeclared-peer", "required-peer", "parent-range", "parent-required", "peer-lock-drift", "optional-dependency", "profile-range", "profile-metadata", "missing-parent-peer", "peer-range-lock-drift", "orphan-peer-metadata", "extra-peer-metadata-field", "non-string-peer-range"]) test(`workspace prerequisites reject optional peer ${defect}`, () => {
  const fixture = optionalPeerFixture();
  const name = "safe-bash-command-fmt", path = `packages/${name}/package.json`;
  const metadata = JSON.parse(fixture.files.get(path));
  const profile = fixture.manifest.poeCode.integration.privateWorkspaces[name];
  if (defect === "undeclared-peer") delete profile.peerDependencies;
  if (defect === "required-peer") {
    metadata.peerDependenciesMeta.yaml.optional = false;
    profile.peerDependenciesMeta.yaml.optional = false;
  }
  if (defect === "parent-range") fixture.manifest.peerDependencies.yaml = "3.0.0";
  if (defect === "parent-required") fixture.manifest.peerDependenciesMeta.yaml.optional = false;
  if (defect === "profile-range") profile.peerDependencies.yaml = "*";
  if (defect === "profile-metadata") delete profile.peerDependenciesMeta;
  if (defect === "missing-parent-peer") delete fixture.manifest.peerDependencies;
  if (defect === "orphan-peer-metadata") for (const target of [metadata, profile]) target.peerDependenciesMeta.unbound = { optional: true };
  if (defect === "extra-peer-metadata-field") for (const target of [metadata, profile]) target.peerDependenciesMeta.yaml.unbound = true;
  if (defect === "non-string-peer-range") for (const target of [metadata, profile, fixture.manifest]) target.peerDependencies.yaml = 2.9;
  if (defect === "optional-dependency") metadata.optionalDependencies = { unbound: "*" };
  for (const field of ["peerDependencies", "peerDependenciesMeta", "optionalDependencies"]) {
    if (metadata[field]) fixture.lock.packages[`packages/${name}`][field] = structuredClone(metadata[field]);
  }
  if (defect === "peer-lock-drift") fixture.lock.packages[`packages/${name}`].peerDependenciesMeta.yaml.optional = false;
  if (defect === "peer-range-lock-drift") fixture.lock.packages[`packages/${name}`].peerDependencies.yaml = "*";
  fixture.files.set(path, Buffer.from(JSON.stringify(metadata)));
  assert.throws(() => distChecks.captureWorkspaceMetadata(fixture.manifest, fixture.lock, fixture.read), /workspace|peer/);
});

for (const defect of ["missing-link", "traversal-link", "identity", "public-package", "version", "runtime-closure", "build-closure", "lock-drift"]) test(`workspace prerequisites reject ${defect}`, () => {
  const fixture = workspacePrerequisiteFixture();
  const name = "safe-bash-command-fmt", path = `packages/${name}/package.json`;
  const metadata = JSON.parse(fixture.files.get(path));
  if (defect === "missing-link") delete fixture.lock.packages[`node_modules/${name}`];
  if (defect === "traversal-link") fixture.lock.packages[`node_modules/${name}`].resolved = "packages/../outside";
  if (defect === "identity") metadata.name = "unrelated";
  if (defect === "public-package") metadata.private = false;
  if (defect === "version") metadata.version = "1.0.0";
  if (defect === "runtime-closure") metadata.dependencies.unbound = "*";
  if (defect === "build-closure") metadata.devDependencies.unbound = "*";
  if (defect === "lock-drift") fixture.lock.packages[`packages/${name}`].version = "1.0.0";
  fixture.files.set(path, Buffer.from(JSON.stringify(metadata)));
  assert.throws(() => distChecks.captureWorkspaceMetadata(fixture.manifest, fixture.lock, fixture.read), /workspace|literal/);
});

function builtWorkspacePrerequisiteFixture() {
  const fixture = workspacePrerequisiteFixture();
  const workspaceMetadata = distChecks.captureWorkspaceMetadata(fixture.manifest, fixture.lock, fixture.read);
  const source = Object.fromEntries([...workspaceMetadata].map(([path, bytes]) => [`/repository/${path}`, bytes]));
  for (const path of workspaceMetadata.keys()) {
    const directory = path.slice(0, -"package.json".length);
    source[`/repository/${directory}dist/index.js`] = "export const marker = 73;\n";
    source[`/repository/${directory}dist/index.d.ts`] = "export declare const marker = 73;\n";
  }
  const io = createFsFromVolume(Volume.fromJSON(source));
  io.mkdirSync("/snapshot");
  return { manifest: fixture.manifest, workspaceMetadata, source, io };
}

function optionalWorkspacePeerFixture() {
  const fixture = workspacePrerequisiteFixture();
  const name = "safe-bash-command-fmt";
  const path = `packages/${name}/package.json`;
  const metadata = JSON.parse(fixture.files.get(path));
  const profile = fixture.manifest.poeCode.integration.privateWorkspaces[name];
  const peer = { yaml: "2.9.0" }, optional = { yaml: { optional: true } };
  for (const declaration of [metadata, profile, fixture.manifest]) {
    declaration.peerDependencies = structuredClone(peer);
    declaration.peerDependenciesMeta = structuredClone(optional);
  }
  return { ...fixture, metadata, profile, path };
}

for (const defect of [null, "profile-peer", "profile-metadata", "parent-peer", "parent-optional", "required-peer", "lock-metadata", "optional-dependency"]) {
  test(`workspace prerequisites authenticate explicitly admitted optional peers: ${defect ?? "valid"}`, () => {
    const fixture = optionalWorkspacePeerFixture();
    if (defect === "profile-peer") delete fixture.profile.peerDependencies;
    if (defect === "profile-metadata") delete fixture.profile.peerDependenciesMeta;
    if (defect === "parent-peer") fixture.manifest.peerDependencies.yaml = "3.0.0";
    if (defect === "parent-optional") fixture.manifest.peerDependenciesMeta.yaml.optional = false;
    if (defect === "required-peer") {
      fixture.metadata.peerDependenciesMeta.yaml.optional = false;
      fixture.profile.peerDependenciesMeta.yaml.optional = false;
    }
    if (defect === "optional-dependency") fixture.metadata.optionalDependencies = { unadmitted: "1.0.0" };
    const locked = fixture.lock.packages[fixture.path.slice(0, -"/package.json".length)];
    for (const field of ["peerDependencies", "peerDependenciesMeta", "optionalDependencies"]) {
      if (fixture.metadata[field]) locked[field] = structuredClone(fixture.metadata[field]);
    }
    if (defect === "lock-metadata") locked.peerDependenciesMeta.yaml.optional = false;
    fixture.files.set(fixture.path, Buffer.from(JSON.stringify(fixture.metadata)));
    const capture = () => distChecks.captureWorkspaceMetadata(fixture.manifest, fixture.lock, fixture.read);
    if (defect) assert.throws(capture, /private workspace|workspace prerequisite lock drift/);
    else assert.deepEqual(JSON.parse(capture().get(fixture.path)), fixture.metadata);
  });
}

test("workspace distribution retains declared codec assets with their private owner", () => {
  const { manifest, workspaceMetadata, io } = builtWorkspacePrerequisiteFixture();
  const name = "safe-bash-command-fmt";
  manifest.poeCode.integration.privateWorkspaces[name].assets = ["./dist/native/LICENSES.txt"];
  const directory = `/repository/packages/${name}/dist/native`;
  io.mkdirSync(directory);
  io.writeFileSync(`${directory}/LICENSES.txt`, "Codec notices\n");
  io.writeFileSync(`${directory}/unlisted.txt`, "Not admitted\n");
  const binding = distChecks.bindWorkspacePrerequisites("/repository", { manifest, workspaceMetadata }, io);
  const files = new Map([["dist/index.js", Buffer.from(`export * from "${name}";\n`)]]);
  const prepared = verifier.prepareWorkspaceDistribution(files, binding);
  assert.equal(prepared.files.get(`dist/internal/workspaces/${name}/native/LICENSES.txt`)?.toString(), "Codec notices\n");
  assert.ok([...prepared.files.keys()].every(path => !path.endsWith("unlisted.txt")));
  io.unlinkSync(`${directory}/LICENSES.txt`);
  assert.throws(() => distChecks.bindWorkspacePrerequisites("/repository", { manifest, workspaceMetadata }, io), /asset/);
  io.symlinkSync("unlisted.txt", `${directory}/LICENSES.txt`);
  assert.throws(() => distChecks.bindWorkspacePrerequisites("/repository", { manifest, workspaceMetadata }, io), /symlink/);
});

test("workspace prerequisites bind built files and reject staged byte or inventory drift", () => {
  const { workspaceMetadata, source, io } = builtWorkspacePrerequisiteFixture();
  const binding = distChecks.bindWorkspacePrerequisites("/repository", { workspaceMetadata }, io);
  distChecks.stageWorkspacePrerequisites(binding, "/snapshot", io);
  const check = () => assertSnapshotInputs("/snapshot", workspaceMetadata, { prerequisites: binding, fileSystem: io });
  check();
  const path = "/snapshot/packages/safe-bash-contracts/dist/index.d.ts";
  io.writeFileSync(path, "changed");
  assert.throws(check, /prerequisite.*changed|snapshot input changed/);
  io.writeFileSync(path, source["/repository/packages/safe-bash-contracts/dist/index.d.ts"]);
  io.writeFileSync("/snapshot/node_modules/safe-bash-contracts/dist/extra.js", "unbound");
  assert.throws(check, /prerequisite.*inventory/);
});

test("captured shared archives do not also bind mutable host build outputs", () => {
  const workspaceMetadata = new Map();
  const files = {};
  for (const name of ["compression", "office-package"]) {
    const path = `packages/${name}/package.json`;
    const bytes = Buffer.from(JSON.stringify({name: `@poe-code/${name}`}));
    workspaceMetadata.set(path, bytes);
    files[`/repository/${path}`] = bytes;
  }
  const io = createFsFromVolume(Volume.fromJSON(files));
  const binding = distChecks.bindWorkspacePrerequisites("/repository", {workspaceMetadata}, io);
  assert.deepEqual(binding.workspaces, []);
});

test("workspace prerequisites reject metadata mutation after capture", () => {
  const { workspaceMetadata, io } = builtWorkspacePrerequisiteFixture();
  const binding = distChecks.bindWorkspacePrerequisites("/repository", { workspaceMetadata }, io);
  binding.workspaces[0].metadata.exports["."].import = "./dist/unapproved.js";
  assert.throws(() => distChecks.assertWorkspacePrerequisites(binding), /prerequisite metadata changed/);
  assert.throws(() => distChecks.stageWorkspacePrerequisites(binding, "/snapshot", io), /prerequisite metadata changed/);
  assert.deepEqual(io.readdirSync("/snapshot"), []);
});

test("workspace prerequisites reject a same-size replacement during capture", () => {
  const { workspaceMetadata, io } = builtWorkspacePrerequisiteFixture();
  const fileSystem = Object.create(io);
  const target = "/repository/packages/safe-bash-command-fmt/dist/index.js";
  fileSystem.readFileSync = path => {
    const bytes = io.readFileSync(path);
    if (path === target) {
      io.writeFileSync(path + ".replacement", bytes);
      io.renameSync(path + ".replacement", path);
    }
    return bytes;
  };
  assert.throws(() => distChecks.bindWorkspacePrerequisites("/repository", { workspaceMetadata }, fileSystem), /prerequisite.*identity changed/);
});

test("workspace prerequisites reject a package name that escapes its staging root", () => {
  const { workspaceMetadata, io } = builtWorkspacePrerequisiteFixture();
  const path = "packages/safe-bash-command-fmt/package.json";
  const metadata = JSON.parse(workspaceMetadata.get(path));
  metadata.name = "../outside";
  const bytes = Buffer.from(JSON.stringify(metadata));
  workspaceMetadata.set(path, bytes);
  io.writeFileSync("/repository/" + path, bytes);
  assert.throws(() => distChecks.bindWorkspacePrerequisites("/repository", { workspaceMetadata }, io), /literal|prerequisite.*name/);
});

test("workspace prerequisites reject output links before reading built payloads", () => {
  const { workspaceMetadata, io } = builtWorkspacePrerequisiteFixture();
  const target = "/repository/packages/safe-bash-command-fmt/dist/index.js";
  io.unlinkSync(target);
  io.symlinkSync("index.d.ts", target);
  const fileSystem = Object.create(io);
  let payloadReads = 0;
  fileSystem.readFileSync = path => { if (path.includes("/dist/")) payloadReads++; return io.readFileSync(path); };
  assert.throws(() => distChecks.bindWorkspacePrerequisites("/repository", { workspaceMetadata }, fileSystem), /prerequisite symlink/);
  assert.equal(payloadReads, 0);
});

test("workspace prerequisites retain only explicit legacy peer routes", () => {
  const sources = new Map([[`${packagePrefix}/src/index.ts`, Buffer.from('export * from "@poe-code/safe-fs/contracts/object";\nexport * from "@poe-code/safe-fs/xml";\n')]]);
  const prerequisites = { workspaces: [{ files: [{ path: "dist/index.js", bytes: Buffer.from('export * from "@poe-code/safe-fs/node";\n') }] }] };
  assert.deepEqual(verifier.committedPeerImports(sources, ts, prerequisites), ["poe-code/safe-fs/core"]);
});

test("workspace distribution retains one private runtime and canonical filesystem identity", () => {
  const { workspaceMetadata, io } = builtWorkspacePrerequisiteFixture();
  for (const suffix of ["js", "d.ts"]) {
    io.writeFileSync(`/repository/packages/safe-bash-command-fmt/dist/index.${suffix}`, 'export { marker } from "safe-bash-contracts";\n');
    io.writeFileSync(`/repository/packages/safe-bash-contracts/dist/index.${suffix}`, 'export { FsError as marker } from "@poe-code/safe-fs/runtime-core";\n');
    io.writeFileSync(`/repository/packages/safe-bash-contracts/dist/unrelated.${suffix}`, "export const unused = 0;\n");
  }
  const binding = distChecks.bindWorkspacePrerequisites("/repository", { workspaceMetadata }, io);
  const files = new Map(["js", "d.ts"].map(suffix => [`dist/index.${suffix}`, Buffer.from('export { marker } from "safe-bash-command-fmt";\nexport { marker as shared } from "safe-bash-contracts";\n')]));
  const peer = { entries: { "poe-code/safe-fs/core": "dist/shared/safe-js/safe-fs-core.js" }, files: [] };
  const prepared = verifier.prepareWorkspaceDistribution(files, binding, peer);
  assert.equal(prepared.files.size, 6);
  for (const suffix of ["js", "d.ts"]) {
    const root = prepared.files.get(`dist/index.${suffix}`).toString();
    assert.ok(root.includes('"./internal/workspaces/safe-bash-command-fmt/index.js"'));
    assert.ok(root.includes('"./internal/workspaces/safe-bash-contracts/index.js"'));
    assert.ok(prepared.files.get(`dist/internal/workspaces/safe-bash-command-fmt/index.${suffix}`).toString().includes('"../safe-bash-contracts/index.js"'));
    assert.ok(prepared.files.get(`dist/internal/workspaces/safe-bash-contracts/index.${suffix}`).toString().includes('"poe-code/safe-fs/core"'));
  }
  assert.ok([...prepared.files.keys()].every(path => !path.includes("unrelated")));
  assert.equal(prepared.inputs.length, prepared.files.size);
});

test("workspace distribution rejects collisions with existing compiled outputs", () => {
  const { workspaceMetadata, io } = builtWorkspacePrerequisiteFixture();
  const binding = distChecks.bindWorkspacePrerequisites("/repository", { workspaceMetadata }, io);
  const files = new Map([
    ["dist/index.js", Buffer.from('export * from "safe-bash-contracts";\n')],
    ["dist/internal/workspaces/safe-bash-contracts/index.js", Buffer.from("export const original = 1;\n")],
  ]);
  assert.throws(() => verifier.prepareWorkspaceDistribution(files, binding), /workspace distribution output collision/);
});

for (const alias of ["@poe-code/safe-fs/contracts/object", "@poe-code/safe-fs/contracts/errors", "@poe-code/safe-fs/xml"])
  test(`workspace distribution uses the maintained canonical alias: ${alias}`, () => {
    const { workspaceMetadata, io } = builtWorkspacePrerequisiteFixture();
    const binding = distChecks.bindWorkspacePrerequisites("/repository", { workspaceMetadata }, io);
    const files = new Map(["js", "d.ts"].map(suffix => [`dist/index.${suffix}`, Buffer.from(`export * from ${JSON.stringify(alias)};\n`)]));
    const peer = { entries: { "poe-code/safe-fs/core": "dist/shared/safe-js/safe-fs-core.js" }, files: [] };
    const prepared = verifier.prepareWorkspaceDistribution(files, binding, peer);
    assert.equal(prepared.files.size, 2);
    for (const bytes of prepared.files.values()) assert.equal(bytes.toString(), 'export * from "poe-code/safe-fs/core";\n');
    assert.throws(() => verifier.prepareWorkspaceDistribution(files, binding, { ...peer, entries: {} }), /canonical peer route/);
  });

function batchFixture(contents = [Buffer.from("first"), Buffer.from("later")], algorithm = "sha1") {
  const entries = contents.map((bytes, index) => ({ path: `src/tab\tλ-${index}.ts`, oid: createHash(algorithm).update(`blob ${bytes.length}\0`).update(bytes).digest("hex"), maximum: 16 * 1024 * 1024 }));
  const objects = new Map(entries.map((entry, index) => [entry.oid, contents[index]]));
  const calls = [];
  const responses = [];
  const git = (args, options) => {
    const ids = options.input.toString().split("\n");
    assert.equal(ids.pop(), "");
    assert.ok(ids.every(oid => objects.has(oid)));
    calls.push({ args, ...options, ids });
    const output = Buffer.concat(ids.flatMap(oid => {
      const bytes = objects.get(oid);
      const header = Buffer.from(`${oid} blob ${bytes.length}\n`);
      return args[1].startsWith("--batch-check") ? [header] : [header, bytes, Buffer.from("\n")];
    }));
    assert.ok(output.length <= options.maxBuffer);
    responses.push(output);
    return output;
  };
  return { entries, contents, algorithm, calls, responses, git };
}

for (const algorithm of ["sha1", "sha256"]) test(`committed batches authenticate ordered binary ${algorithm} bodies with owned bytes`, () => {
  const fixture = batchFixture([Buffer.from([0, 10, 255, 13]), Buffer.from("header-like\nbytes\0")], algorithm);
  const files = distChecks.readCommittedBlobs(fixture.entries, algorithm, fixture.git);
  assert.equal(fixture.calls.length, 2);
  assert.ok(fixture.calls[0].args[1].startsWith("--batch-check"));
  assert.equal(fixture.calls[1].args[1], "--batch");
  assert.deepEqual([...files.keys()], fixture.entries.map(entry => entry.path));
  for (const response of fixture.responses) response.fill(0);
  for (const [index, entry] of fixture.entries.entries()) assert.deepEqual(files.get(entry.path), fixture.contents[index]);
});

test("committed batches reject invalid request identities and bounds before invoking Git", () => {
  const fixture = batchFixture();
  const neverGit = () => assert.fail("invalid request reached Git");
  for (const oid of ["HEAD", "a".repeat(39), "a".repeat(64), "A".repeat(40), "a".repeat(40) + "\nHEAD", "a".repeat(40) + "\0"]) {
    assert.throws(() => distChecks.readCommittedBlobs([{ ...fixture.entries[0], oid }], "sha1", neverGit), /match/);
  }
  for (const maximum of [-1, 0.5, Infinity, 16 * 1024 * 1024 + 1]) {
    assert.throws(() => distChecks.readCommittedBlobs([{ ...fixture.entries[0], maximum }], "sha1", neverGit), /input budget/);
  }
  for (const bootstrapCount of [0, -1, 0.5, 3, Infinity]) {
    assert.throws(() => distChecks.readCommittedBlobs(fixture.entries, "sha1", neverGit, { bootstrapCount }), /bootstrap entry budget/);
  }
  assert.throws(() => distChecks.readCommittedBlobs([], "sha1", neverGit), /entry budget/);
  assert.throws(() => distChecks.readCommittedBlobs(fixture.entries, "md5", neverGit), /hash algorithm/);
  assert.throws(() => distChecks.readCommittedBlobs([fixture.entries[0], fixture.entries[0]], "sha1", neverGit), /duplicate path/);
});

test("committed batches retain empty and repeated objects as independently owned path bytes", () => {
  const fixture = batchFixture([Buffer.alloc(0), Buffer.from("same"), Buffer.from("same")]);
  const files = distChecks.readCommittedBlobs(fixture.entries, fixture.algorithm, fixture.git, { bootstrapCount: 2 });
  assert.deepEqual(fixture.calls.map(call => call.ids.length), [3, 2, 1]);
  assert.equal(files.get(fixture.entries[0].path).length, 0);
  files.get(fixture.entries[1].path).fill(0);
  assert.deepEqual(files.get(fixture.entries[2].path), Buffer.from("same"));
});

for (const [name, transform] of [
  ["wrong oid", lines => { lines[0] = "0".repeat(40) + lines[0].slice(40); }],
  ["wrong type", lines => { lines[0] = lines[0].replace(" blob ", " tree "); }],
  ["reordered records", lines => { [lines[0], lines[1]] = [lines[1], lines[0]]; }],
  ["duplicate record", lines => { lines[1] = lines[0]; }],
  ["missing object", lines => { lines[0] = lines[0].slice(0, 40) + " missing"; }],
  ["missing record", lines => { lines.splice(1, 1); }],
  ["unterminated record", lines => { lines.pop(); }],
  ["extra record", lines => { lines.splice(2, 0, lines[0]); }],
  ...["01", "-1", "+1", "1e1", "1.0", " 1", "9007199254740993"].map(size => [`noncanonical size ${size}`, lines => { lines[0] = lines[0].slice(0, lines[0].lastIndexOf(" ") + 1) + size; }]),
]) test(`committed batch metadata rejects ${name} before any body request`, () => {
  const fixture = batchFixture();
  assert.throws(() => distChecks.readCommittedBlobs(fixture.entries, fixture.algorithm, (args, options) => {
    assert.ok(args[1].startsWith("--batch-check"), "metadata refusal must precede every body request");
    const lines = fixture.git(args, options).toString().split("\n");
    transform(lines);
    return Buffer.from(lines.join("\n"));
  }), /committed batch/);
  assert.equal(fixture.calls.length, 1);
});

for (const budget of ["per-input", "aggregate", "count"]) test(`committed batches enforce ${budget} budgets before any body request`, () => {
  const fixture = batchFixture();
  const entries = budget === "count" ? Array.from({ length: 10001 }, () => fixture.entries[0])
    : budget === "aggregate" ? Array.from({ length: 9 }, (_, index) => ({ ...fixture.entries[0], path: `src/${index}.ts` })) : fixture.entries;
  let requests = 0;
  assert.throws(() => distChecks.readCommittedBlobs(entries, fixture.algorithm, args => {
    requests += 1;
    assert.ok(args[1].startsWith("--batch-check"), "all size budgets must precede body requests");
    return Buffer.from(entries.map((entry, index) => `${entry.oid} blob ${budget === "aggregate" ? 16 * 1024 * 1024 : index === entries.length - 1 ? entry.maximum + 1 : 5}\n`).join(""));
  }, { bootstrapCount: 1, validateBootstrap() { assert.fail("all budgets must precede bootstrap validation"); } }), /committed.*budget|committed blob size/);
  assert.equal(requests, budget === "count" ? 0 : 1);
});

for (const [name, transform] of [
  ["wrong oid", bytes => { bytes[0] = bytes[0] === 48 ? 49 : 48; return bytes; }],
  ["wrong type", bytes => Buffer.from(bytes.toString().replace(" blob ", " tree "))],
  ["changed size", bytes => Buffer.from(bytes.toString().replace(" blob 5\n", " blob 6\n"))],
  ["changed payload", bytes => { bytes[bytes.indexOf(10) + 1] ^= 1; return bytes; }],
  ["truncated frame", bytes => bytes.subarray(0, -1)],
  ["invalid terminator", bytes => { bytes[bytes.length - 1] = 0; return bytes; }],
  ["trailing bytes", bytes => Buffer.concat([bytes, Buffer.from("extra")])],
  ["reordered frames", bytes => { const split = bytes.indexOf(10) + 7; return Buffer.concat([bytes.subarray(split), bytes.subarray(0, split)]); }],
]) test(`committed batch bodies reject ${name}`, () => {
  const fixture = batchFixture();
  assert.throws(() => distChecks.readCommittedBlobs(fixture.entries, fixture.algorithm, (args, options) => {
    const bytes = fixture.git(args, options);
    return args[1] === "--batch" ? transform(bytes) : bytes;
  }), /committed batch|committed blob identity/);
  assert.equal(fixture.calls.length, 2);
});

test("committed body batches remain serial and bounded after complete metadata admission", () => {
  const fixture = batchFixture([Buffer.alloc(8 * 1024 * 1024, 1), Buffer.alloc(8 * 1024 * 1024, 2), Buffer.from("last")]);
  const files = distChecks.readCommittedBlobs(fixture.entries, fixture.algorithm, fixture.git);
  assert.deepEqual(fixture.calls.map(call => call.ids.length), [3, 2, 1]);
  assert.ok(fixture.calls[0].args[1].startsWith("--batch-check"));
  for (const call of fixture.calls.slice(1)) {
    assert.equal(call.args[1], "--batch");
    assert.ok(call.maxBuffer <= 16 * 1024 * 1024 + call.ids.length * 128);
  }
  for (const [index, entry] of fixture.entries.entries()) assert.deepEqual(files.get(entry.path), fixture.contents[index]);
});

test("committed batches validate bootstrap authority before requesting source bodies", () => {
  for (const refuse of [false, true]) {
    const fixture = batchFixture();
    let validations = 0;
    const run = () => distChecks.readCommittedBlobs(fixture.entries, fixture.algorithm, fixture.git, {
      bootstrapCount: 1,
      validateBootstrap(files) {
        validations += 1;
        assert.deepEqual([...files.keys()], [fixture.entries[0].path]);
        assert.deepEqual(fixture.calls.map(call => call.ids.length), [2, 1]);
        if (refuse) throw new Error("untrusted bootstrap");
      },
    });
    if (refuse) assert.throws(run, /untrusted bootstrap/);
    else assert.equal(run().size, 2);
    assert.equal(validations, 1);
    assert.equal(fixture.calls.length, refuse ? 2 : 3);
  }
});

test("historical archive peer contract admits its required peer and approved pinned runtime dependencies", () => {
  const manifest = archiveManifestFixture();
  assert.deepEqual(manifest.peerDependencies, { "poe-code": ">=13.0.0", yaml: "2.9.0", "@poe-platform/tesseract": "^0.1.0" });
  distChecks.assertArchiveDependencyContract(manifest);
  distChecks.assertArchiveDependencyContract({ ...manifest, peerDependenciesMeta: { ...manifest.peerDependenciesMeta, "poe-code": { optional: false } } });
});

function dependencyFixture() {
  const manifest = archiveManifestFixture();
  const lock = JSON.parse(readRegularInput(resolve(authority, "../.."), "package-lock.json", 16 * 1024 * 1024));
  // This fixture independently exercises explicit pinned package artifacts.
  manifest.dependencies.pako = "3.0.1";
  lock.packages[packagePrefix] = structuredClone(manifest);
  const tools = resolveTools();
  const artifacts = {};
  const files = {};
  for (const [index, name] of ["@noble/ciphers", "@noble/hashes", "pako"].entries()) {
    const source = tools.dependencyArtifactPath(lock.packages[`node_modules/${name}`].integrity);
    artifacts[name] = `/artifacts/dependency-${index}.tgz`;
    files[artifacts[name]] = readRegularInput(dirname(source), source.slice(dirname(source).length + 1), 8 * 1024 * 1024);
  }
  const fileSystem = createFsFromVolume(Volume.fromJSON(files));
  fileSystem.mkdirSync("/owned");
  const sources = distChecks.captureSharedArchiveSources(resolve(authority, "../.."));
  const officePath = "packages/office-package/package.json";
  const office = JSON.parse(sources.get(officePath));
  office.version = "0.0.1";
  office.dependencies = { "@poe-code/compression": "*", "safe-bash-checksum-engine": "*" };
  sources.set(officePath, Buffer.from(JSON.stringify(office)));
  lock.packages["packages/office-package"] = structuredClone(office);
  const compressionPath = "packages/compression/package.json";
  const compression = JSON.parse(sources.get(compressionPath));
  compression.version = "0.0.1";
  compression.dependencies = { "safe-bash-byte-codec-engine": "*" };
  sources.set(compressionPath, Buffer.from(JSON.stringify(compression)));
  lock.packages["packages/compression"] = structuredClone(compression);
  for (const directory of ["office-package", "compression"]) {
    lock.packages[`node_modules/@poe-code/${directory}`] = { resolved: `packages/${directory}`, link: true };
  }
  const workspaceMetadata = new Map();
  // These controls authenticate prerequisite bytes, not codec behavior. Explicit
  // fixture declarations keep them independent of another package's build.
  const step = "{ read: number; written: number; status: number; message: string }";
  const codecTypes = `export declare class RustInflater { constructor(bits: number); readonly gzip: boolean; push(input: Uint8Array, output: Uint8Array, final: boolean): ${step}; reset(): void; close(): void; }\nexport declare class RustDeflater { constructor(bits: number, level: number); push(input: Uint8Array, output: Uint8Array, final: boolean): ${step}; close(): void; }\n`;
  manifest.poeCode.integration.privateWorkspaces = {};
  for (const [name, asset, declarations] of [
    ["safe-bash-byte-codec-engine", "codec.wasm", { "index.d.ts": codecTypes }],
    ["safe-bash-checksum-engine", "checksum.wasm", { "index.d.ts": "export {};\n", "crc32.d.ts": "export declare function crc32(bytes: Uint8Array, previous?: number): number;\n" }],
  ]) {
    const directory = `packages/${name}`;
    const privateImport = name === "safe-bash-byte-codec-engine" ? "#byte-codec-wasm" : "#checksum-wasm";
    const metadata = { name, version: "0.0.1", private: true, type: "module", imports: { [privateImport]: "./dist/module.js" }, exports: Object.fromEntries(Object.keys(declarations).map(path => [path === "index.d.ts" ? "." : `./${path.slice(0, -5)}`, { types: `./dist/${path}`, import: `./dist/${path.slice(0, -5)}.js` }])) };
    const metadataBytes = Buffer.from(JSON.stringify(metadata));
    workspaceMetadata.set(`${directory}/package.json`, metadataBytes);
    manifest.poeCode.integration.privateWorkspaces[name] = { assets: [`./dist/${asset}`] };
    const inputs = { "package.json": metadataBytes, [`dist/${asset}`]: Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]),
      "dist/runtime.js": `import ${JSON.stringify(privateImport)};\n`,
      "dist/module.js": 'throw new Error("Synthetic archive prerequisite must not execute");\n' };
    for (const [path, bytes] of Object.entries(declarations)) {
      inputs[`dist/${path}`] = bytes;
      inputs[`dist/${path.slice(0, -5)}.js`] = 'import "./runtime.js";\n';
    }
    for (const [path, bytes] of Object.entries(inputs)) {
      fileSystem.mkdirSync(dirname(`/repository/${directory}/${path}`), { recursive: true });
      fileSystem.writeFileSync(`/repository/${directory}/${path}`, bytes);
    }
  }
  const prerequisites = distChecks.bindWorkspacePrerequisites("/repository", { manifest, workspaceMetadata }, fileSystem);
  return { manifest, lock, tools, artifacts, fileSystem, files: sources, workspaceMetadata, prerequisites };
}

for (const defect of ["missing", "forged", "changed-bytes", "wrong-metadata", "wrong-commit"]) test(`shared compression archive rejects Rust prerequisite ${defect}`, async () => {
  const fixture = dependencyFixture();
  if (defect === "missing") delete fixture.prerequisites;
  if (defect === "forged") fixture.prerequisites = { ...fixture.prerequisites };
  if (defect === "changed-bytes") fixture.prerequisites.workspaces[0].files.find(file => file.path.endsWith(".wasm")).bytes[0] ^= 1;
  if (defect === "wrong-metadata") fixture.workspaceMetadata.set("packages/safe-bash-byte-codec-engine/package.json", Buffer.from("{}"));
  if (defect === "wrong-commit") fixture.sourceCommit = "different-commit";
  await assert.rejects(distChecks.prepareArchiveDependencies(fixture, fixture.tools, "/owned", fixture), /prerequisite/);
});

test("development codec pins stage authenticated build inputs without runtime dependencies", async () => {
  const fixture = dependencyFixture();
  fixture.manifest.devDependencies = { ...fixture.manifest.devDependencies, ...fixture.manifest.dependencies };
  fixture.manifest.dependencies = {};
  fixture.lock.packages[packagePrefix].dependencies = {};
  fixture.lock.packages[packagePrefix].devDependencies = structuredClone(fixture.manifest.devDependencies);
  const bindings = await distChecks.prepareArchiveDependencies(fixture, fixture.tools, "/owned", fixture);
  assert.deepEqual(bindings.map(binding => binding.name), ["@noble/ciphers", "@noble/hashes", "pako", "safe-bash-byte-codec-engine", "safe-bash-checksum-engine", "@poe-code/compression", "@poe-code/office-package"]);
  fixture.fileSystem.mkdirSync("/snapshot");
  distChecks.stageArchiveDependencies(bindings, "/snapshot", fixture.fileSystem);
  distChecks.stageWorkspacePrerequisites(fixture.prerequisites, "/snapshot", fixture.fileSystem);
  distChecks.assertArchiveDependencies(bindings, "/snapshot", fixture.fileSystem);
  assert.equal(fixture.fileSystem.existsSync("/snapshot/node_modules/pako/dist/pako.d.ts"), true);
  assert.deepEqual(fixture.manifest.dependencies, {});
});

for (const defect of ["pin", "lock-pin", "lock-integrity"]) test(`development codec admission rejects ${defect}`, () => {
  const fixture = dependencyFixture();
  fixture.manifest.devDependencies = { ...fixture.manifest.devDependencies, ...fixture.manifest.dependencies };
  fixture.manifest.dependencies = {};
  fixture.lock.packages[packagePrefix].dependencies = {};
  fixture.lock.packages[packagePrefix].devDependencies = structuredClone(fixture.manifest.devDependencies);
  if (defect === "pin") fixture.manifest.devDependencies.pako = "^3.0.1";
  if (defect === "lock-pin") fixture.lock.packages[packagePrefix].devDependencies.pako = "3.0.0";
  if (defect === "lock-integrity") fixture.lock.packages["node_modules/pako"].integrity = "unapproved";
  assert.throws(() => distChecks.assertArchiveDependencyLock(fixture.manifest, fixture.lock), /dependency/);
  assert.deepEqual(fixture.fileSystem.readdirSync("/owned"), []);
});

test("shared archive dependencies require exact captured sources and never substitute host dist", async () => {
  const fixture = dependencyFixture();
  const omitted = { ...fixture, files: new Map(fixture.files) };
  omitted.files.delete("packages/office-package/src/zip.ts");
  await assert.rejects(distChecks.prepareArchiveDependencies(omitted, fixture.tools, "/owned", fixture), /shared archive.*source/);
  assert.equal(fixture.fileSystem.existsSync("/owned/dependency-artifacts/office-package.tgz"), false);
});

for (const defect of ["missing-source", "dependency", "source-import"]) test(`shared compression archive rejects ${defect}`, async () => {
  const fixture = dependencyFixture();
  if (defect === "missing-source") fixture.files.delete("packages/compression/src/bytes.ts");
  if (defect === "dependency") {
    const path = "packages/compression/package.json";
    const metadata = JSON.parse(fixture.files.get(path));
    metadata.dependencies.unapproved = "1.0.0";
    fixture.files.set(path, Buffer.from(JSON.stringify(metadata)));
  }
  if (defect === "source-import") fixture.files.set("packages/compression/src/index.ts", Buffer.from('export { hidden } from "/outside/private.js";'));
  await assert.rejects(distChecks.prepareArchiveDependencies(fixture, fixture.tools, "/owned", fixture), /shared archive/);
  assert.equal(fixture.fileSystem.existsSync("/owned/dependency-artifacts/compression.tgz"), false);
});

test("shared archive source capture retains owned bytes and refuses source links", () => {
  const source = "/repo";
  const files = Object.fromEntries([...distChecks.captureSharedArchiveSources(resolve(authority, "../.."))].map(([path, bytes]) => [source + "/" + path, bytes]));
  const memory = createFsFromVolume(Volume.fromJSON(files));
  const captured = distChecks.captureSharedArchiveSources(source, memory);
  memory.writeFileSync(source + "/packages/office-package/src/zip.ts", "changed");
  assert.notEqual(captured.get("packages/office-package/src/zip.ts").toString(), "changed");
  memory.unlinkSync(source + "/packages/office-package/src/zip.ts");
  memory.symlinkSync(source + "/packages/office-package/src/runtime.ts", source + "/packages/office-package/src/zip.ts");
  assert.throws(() => distChecks.captureSharedArchiveSources(source, memory), /unadmitted type-input/);
});

test("shared archive compilation uses supplied source bytes and binds only exact emitted declarations", async () => {
  const fixture = dependencyFixture();
  for (const name of ["index", "runtime", "compression", "zip", "zip-sync", "zip-source", "zip-index", "zip-entry-storage", "zip-write-storage"]) fixture.files.set("packages/office-package/src/" + name + ".ts", Buffer.from("export const capturedValue: number = 73;\n"));
  const bindings = await distChecks.prepareArchiveDependencies(fixture, fixture.tools, "/owned", fixture);
  const shared = bindings.find(binding => binding.name === "@poe-code/office-package");
  assert.match(shared.files.find(file => file.path === "dist/zip.js").bytes.toString(), /capturedValue = 73/);
  const committed = new Map([["package.json", Buffer.from("{}")]]);
  const memory = fixture.fileSystem;
  memory.mkdirSync("/snapshot"); memory.writeFileSync("/snapshot/package.json", "{}");
  for (const dependency of bindings.filter(binding => binding.kind === "captured-workspace")) for (const file of dependency.files.filter(file => file.path.endsWith(".d.ts"))) {
    const destination = "/snapshot/packages/" + dependency.name.split("/").at(-1) + "/" + file.path;
    memory.mkdirSync(dirname(destination), { recursive: true }); memory.writeFileSync(destination, file.bytes);
  }
  const check = () => assertSnapshotInputs("/snapshot", committed, { dependencies: bindings, fileSystem: memory });
  check();
  memory.writeFileSync("/snapshot/packages/office-package/dist/zip.d.ts", "changed");
  assert.throws(check, /snapshot input changed/);
});

for (const defect of ["dependency", "lifecycle", "version", "missing-configuration", "unavailable-import"]) test(`shared archive source admission rejects ${defect}`, async () => {
  const fixture = dependencyFixture();
  const path = "packages/office-package/package.json";
  const metadata = JSON.parse(fixture.files.get(path));
  if (defect === "dependency") metadata.dependencies.unapproved = "1.0.0";
  if (defect === "lifecycle") metadata.scripts.prepare = "unapproved";
  if (defect === "version") metadata.version = "0.0.2";
  fixture.files.set(path, Buffer.from(JSON.stringify(metadata)));
  if (defect === "missing-configuration") fixture.files.delete("tsconfig.json");
  if (defect === "unavailable-import") fixture.files.set("packages/office-package/src/zip.ts", Buffer.from('export { secret } from "/outside/secret.js";\n'));
  await assert.rejects(distChecks.prepareArchiveDependencies(fixture, fixture.tools, "/owned", fixture), /shared archive/);
  assert.equal(fixture.fileSystem.existsSync("/owned/dependency-artifacts/office-package.tgz"), false);
});

test("private archive dependency contract binds only the approved exact versions and committed registry integrity", () => {
  const { manifest, lock } = dependencyFixture();
  distChecks.assertArchiveDependencyContract(manifest);
  distChecks.assertArchiveDependencyLock(manifest, lock);
  for (const dependencies of [
    { ...manifest.dependencies, other: "1.0.0" },
    { ...manifest.dependencies, pako: "^3.0.1" },
    { ...manifest.dependencies, pako: "npm:pako@3.0.1" },
    { "@noble/hashes": "2.4.0" },
  ]) assert.throws(() => distChecks.assertArchiveDependencyContract({ ...manifest, dependencies }), /runtime dependency/);
  for (const change of [
    entry => { entry.version = "2.4.1"; },
    entry => { entry.integrity = `sha512-${Buffer.alloc(64).toString("base64")}`; },
    entry => { entry.resolved = "https://unapproved.invalid/hashes-2.4.0.tgz"; },
    entry => { entry.dependencies = { hidden: "1.0.0" }; },
    entry => { entry.optionalDependencies = { hidden: "1.0.0" }; },
    entry => { entry.peerDependencies = { hidden: "1.0.0" }; },
    entry => { entry.link = true; },
    entry => { entry.hasInstallScript = true; },
  ]) {
    const changed = structuredClone(lock);
    change(changed.packages["node_modules/@noble/hashes"]);
    assert.throws(() => distChecks.assertArchiveDependencyLock(manifest, changed), /dependency/);
  }
  const shadowed = structuredClone(lock);
  shadowed.packages[`${packagePrefix}/node_modules/@noble/hashes`] = { ...lock.packages["node_modules/@noble/hashes"] };
  assert.throws(() => distChecks.assertArchiveDependencyLock(manifest, shadowed), /dependency/);
});

for (const path of ["packages/office-package/node_modules/pako", "packages/office-package/node_modules/@noble/hashes", "packages/node_modules/@poe-code/office-package", "packages/compression/node_modules/pako", "packages/office-package/node_modules/@poe-code/compression"]) test(`shared archive rejects shadowed dependency lock entry ${path}`, () => {
  const fixture = dependencyFixture();
  const lock = structuredClone(fixture.lock);
  lock.packages[path] = { version: "9.0.0", resolved: "file:unapproved" };
  assert.throws(() => distChecks.assertArchiveDependencyLock(fixture.manifest, lock), /shadowed dependency|shadowed workspace/);
});

test("committed export mirroring preserves nested type/browser condition keys and rejects invalid targets", () => {
  const source = { types: { browser: "./dist/core.d.ts", default: "./dist/index.d.ts" }, browser: "./dist/core.browser.js", import: "./dist/index.js", custom: null };
  assert.deepEqual(distChecks.mirrorArchiveExportTargets(source), {
    types: { browser: "./packages/safe-bash/dist/core.d.ts", default: "./packages/safe-bash/dist/index.d.ts" },
    browser: "./packages/safe-bash/dist/core.browser.js", import: "./packages/safe-bash/dist/index.js", custom: null,
  });
  for (const target of [true, 1, ["./dist/index.js"], "../outside.js", "./../outside.js"]) {
    assert.throws(() => distChecks.mirrorArchiveExportTargets({ types: { default: target } }), /export|path/);
  }
});

test("committed export mirroring preserves single filename patterns without admitting path globs", () => {
  assert.deepEqual(distChecks.mirrorArchiveExportTargets({ types: { default: "./dist/contracts/*.d.ts" }, import: "./dist/contracts/*.js" }), {
    types: { default: "./packages/safe-bash/dist/contracts/*.d.ts" }, import: "./packages/safe-bash/dist/contracts/*.js",
  });
  for (const target of ["./dist/**.js", "./dist/*/*.js", "./dist/*/index.js", "./dist/../*.js", "./dist/[abc]*.js", "./dist/{a,b}*.js", "./dist/*?.js", "./dist/\\*.js", "./dist/*.js\n"]) {
    assert.throws(() => distChecks.mirrorArchiveExportTargets(target), /export|path/);
  }
});

test("private archive dependency artifacts stage exact authenticated bytes and reject installed drift", async () => {
  const fixture = dependencyFixture();
  const bindings = await distChecks.prepareArchiveDependencies(fixture, fixture.tools, "/owned", fixture);
  assert.deepEqual(bindings.map(binding => binding.name), ["@noble/ciphers", "@noble/hashes", "pako", "safe-bash-byte-codec-engine", "safe-bash-checksum-engine", "@poe-code/compression", "@poe-code/office-package"]);
  fixture.fileSystem.mkdirSync("/snapshot");
  distChecks.stageArchiveDependencies(bindings, "/snapshot", fixture.fileSystem);
  distChecks.assertArchiveDependencies(bindings, "/snapshot", fixture.fileSystem);
  const shared = bindings.find(binding => binding.name === "@poe-code/office-package");
  assert.deepEqual([...new Set(bindings.filter(binding => binding.kind === "captured-workspace").flatMap(binding => binding.sources.map(source => source.path)))], [...fixture.files.keys()]);
  assert.throws(() => distChecks.assertArchiveDependencyArtifacts(bindings.map(binding => binding === shared ? { ...shared } : binding), fixture.fileSystem), /captured compilation/);
  const rust = bindings.find(binding => binding.name === "safe-bash-byte-codec-engine");
  assert.throws(() => distChecks.assertArchiveDependencyArtifacts(bindings.map(binding => binding === rust ? { ...rust } : binding), fixture.fileSystem), /prerequisite/);
  const files = {
    "node_modules/@poe-platform/safe-bash/package.json": '{"type":"module"}',
    "node_modules/@poe-platform/safe-bash/dist/index.js": 'export { ecb } from "@noble/ciphers/aes.js"; export { sha256 } from "@noble/hashes/sha2.js"; export { gzip } from "pako"; export { createZipCodec } from "@poe-code/office-package/zip"; export { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";',
    "node_modules/@poe-platform/safe-bash/dist/fs/s3/http/index.js": "export {};",
    "node_modules/poe-code/package.json": '{"type":"module"}',
    "node_modules/poe-code/index.js": "export {};",
  };
  for (const [path, bytes] of Object.entries(files)) {
    fixture.fileSystem.mkdirSync(dirname(`/snapshot/${path}`), { recursive: true });
    fixture.fileSystem.writeFileSync(`/snapshot/${path}`, bytes);
  }
  const peer = { entries: { "poe-code/safe-fs": "index.js" }, files: ["package.json", "index.js"].map(path => ({ path, sha256: digest(files[`node_modules/poe-code/${path}`]) })) };
  const packed = Object.keys(files).filter(path => path.startsWith("node_modules/@poe-platform/safe-bash/")).map(path => path.slice("node_modules/@poe-platform/safe-bash/".length));
  const bind = () => verifier.bindPackedConsumer("/snapshot", packed, peer, { publicEntries: new Map(), declarations: new Map() }, ts, fixture.fileSystem, bindings);
  const closure = bind();
  assert.equal(closure.entries["@noble/ciphers/aes.js"], "node_modules/@noble/ciphers/aes.js");
  assert.equal(closure.entries["@noble/hashes/sha2.js"], "node_modules/@noble/hashes/sha2.js");
  assert.equal(closure.entries.pako, "node_modules/pako/dist/pako.mjs");
  assert.equal(closure.entries["@poe-code/office-package/zip"], "node_modules/@poe-code/office-package/dist/zip.js");
  assert.equal(closure.entries["@poe-code/office-package/zip-sync"], "node_modules/@poe-code/office-package/dist/zip-sync.js");
  assert.equal(closure.edges["node_modules/@poe-code/office-package/dist/zip-sync.js"]["@poe-code/compression"], "node_modules/@poe-code/compression/dist/index.js");
  assert.equal(closure.edges["node_modules/@poe-code/office-package/dist/compression.js"]["@poe-code/compression"], "node_modules/@poe-code/compression/dist/index.js");
  for (const name of ["index", "bytes"]) assert.equal(closure.edges[`node_modules/@poe-code/compression/dist/${name}.js`].pako, undefined);
  for (const name of ["index", "bytes"]) assert.equal(closure.edges[`node_modules/@poe-code/compression/dist/${name}.js`]["safe-bash-byte-codec-engine"], "node_modules/safe-bash-byte-codec-engine/dist/index.js");
  for (const name of ["byte-codec", "checksum"]) assert.equal(closure.edges[`node_modules/safe-bash-${name}-engine/dist/runtime.js`][`#${name}-wasm`], `node_modules/safe-bash-${name}-engine/dist/module.js`);
  assert.equal(closure.entries["@noble/hashes/argon2.js"], undefined);
  fixture.fileSystem.writeFileSync("/snapshot/node_modules/@poe-platform/safe-bash/dist/index.js", 'import "pako/dist/pako.mjs";');
  assert.throws(bind, /Unbound runtime dependency/);
  const changed = "/snapshot/node_modules/pako/dist/pako.mjs";
  const original = fixture.fileSystem.readFileSync(changed);
  fixture.fileSystem.writeFileSync(changed, "export const changed = true;");
  assert.throws(() => distChecks.assertArchiveDependencies(bindings, "/snapshot", fixture.fileSystem), /dependency.*drift/);
  fixture.fileSystem.writeFileSync(changed, original);
  fixture.fileSystem.writeFileSync("/snapshot/node_modules/pako/unbound.js", "export {};");
  assert.throws(() => distChecks.assertArchiveDependencies(bindings, "/snapshot", fixture.fileSystem), /dependency.*inventory/);
  fixture.fileSystem.unlinkSync("/snapshot/node_modules/pako/unbound.js");
  fixture.fileSystem.unlinkSync("/snapshot/node_modules/@poe-code/office-package/package.json");
  assert.throws(() => distChecks.assertArchiveDependencies(bindings, "/snapshot", fixture.fileSystem), /dependency.*inventory/);
});

test("private archive offline installation uses only owned pinned tarballs without host module fallback", async () => {
  await withRepository(() => {}, async fixture => {
    const tools = resolveTools();
    const bindings = await distChecks.prepareArchiveDependencies(fixture, tools, fixture.output);
    const staging = join(fixture.output, "private");
    mkdirSync(join(staging, "package/dist/fs/s3/http"), { recursive: true });
    writeFileSync(join(staging, "package/package.json"), JSON.stringify(fixture.manifest));
    writeFileSync(join(staging, "package/dist/index.js"), 'import { sha256 } from "@noble/hashes/sha2.js"; import { ecb } from "@noble/ciphers/aes.js"; export const verified = sha256(new Uint8Array()).length === 32 && ecb(new Uint8Array(16), { disablePadding: true }).encrypt(new Uint8Array(16)).length === 16;');
    writeFileSync(join(staging, "package/dist/fs/s3/http/index.js"), 'export {};');
    const packed = ["package.json", "dist/index.js", "dist/fs/s3/http/index.js"];
    const archive = join(fixture.output, "private.tgz");
    tools.tar.c({ cwd: staging, file: archive, gzip: true, sync: true, portable: true, noPax: true }, packed.map(path => `package/${path}`));
    const consumer = join(fixture.output, "consumer");
    mkdirSync(consumer);
    writeFileSync(join(consumer, "package.json"), '{"name":"private-dependency-control","private":true,"type":"module"}');
    const environment = cleanEnvironment(fixture.output);
    const installed = spawnSync(process.execPath, [tools.npmCli, "install", "--prefix", consumer, "--workspaces=false", "--offline", "--ignore-scripts", "--omit=dev", "--no-package-lock", "--no-audit", "--no-fund", "--legacy-peer-deps", archive, ...bindings.map(binding => binding.tarball)], { cwd: consumer, env: environment, encoding: "utf8", timeout: 90000, maxBuffer: 2 * 1024 * 1024 });
    assert.ifError(installed.error);
    assert.equal(installed.status, 0, installed.stderr);
    distChecks.assertArchiveDependencies(bindings, consumer);
    verifier.bindPackedConsumer(consumer, packed, { entries: {}, files: [] }, { publicEntries: new Map(), declarations: new Map() }, ts, undefined, bindings);
    const runtime = spawnSync(process.execPath, ["--input-type=module", "-e", 'import { verified } from "@poe-platform/safe-bash"; if (!verified) process.exitCode = 1;'], { cwd: consumer, env: environment, encoding: "utf8", timeout: 10000, maxBuffer: 1048576 });
    assert.ifError(runtime.error);
    assert.equal(runtime.status, 0, runtime.stderr);
    assert.equal(existsSync(fixture.marker), false);
  });
});

test("private archive dependency artifacts reject corrupt bytes and unapproved provenance before parsing", async () => {
  for (const defect of ["bytes", "registry", "extra artifact", "symlink", "hardlink"]) {
    const fixture = dependencyFixture();
    const artifact = fixture.artifacts.pako;
    if (defect === "bytes") fixture.fileSystem.writeFileSync(artifact, "not the pinned registry tarball");
    if (defect === "registry") fixture.lock.packages["node_modules/pako"].resolved = "file:/host/pako.tgz";
    if (defect === "extra artifact") fixture.artifacts.other = artifact;
    if (defect === "symlink") {
      fixture.fileSystem.renameSync(artifact, `${artifact}.target`);
      fixture.fileSystem.symlinkSync(`${artifact}.target`, artifact);
    }
    if (defect === "hardlink") fixture.fileSystem.linkSync(artifact, `${artifact}.alias`);
    await assert.rejects(distChecks.prepareArchiveDependencies(fixture, fixture.tools, "/owned", fixture));
    assert.equal(fixture.fileSystem.existsSync("/owned/dependency-artifacts/pako.tgz"), false);
  }
});

test("archive peer contract retains the explicit historical zero-peer profile", () => {
  distChecks.assertArchiveDependencyContract({ dependencies: {}, devDependencies: { typescript: "5.9.2" } });
  distChecks.assertArchiveDependencyContract({ peerDependencies: {}, peerDependenciesMeta: {} });
  distChecks.assertArchiveDependencyContract({ peerDependencies: { "poe-code": ">=13.0.0" } });
  distChecks.assertArchiveDependencyContract({ peerDependencies: { "poe-code": ">=13.0.0" }, peerDependenciesMeta: { "poe-code": { optional: false } } });
});

for (const [name, change] of [
  ["other peer", manifest => { manifest.peerDependencies.other = "*"; }],
  ["different range", manifest => { manifest.peerDependencies["poe-code"] = "^13.0.0"; }],
  ["development range", manifest => { manifest.peerDependencies["poe-code"] = "*"; }],
  ["optional canonical peer", manifest => { manifest.peerDependenciesMeta = { "poe-code": { optional: true } }; }],
  ["different optional YAML version", manifest => { manifest.peerDependencies.yaml = "*"; }],
  ["required YAML peer", manifest => { manifest.peerDependenciesMeta.yaml.optional = false; }],
  ["missing YAML optional metadata", manifest => { delete manifest.peerDependenciesMeta.yaml; }],
  ["different optional Tesseract version", manifest => { manifest.peerDependencies["@poe-platform/tesseract"] = "*"; }],
  ["required Tesseract peer", manifest => { manifest.peerDependenciesMeta["@poe-platform/tesseract"].optional = false; }],
  ["missing Tesseract optional metadata", manifest => { delete manifest.peerDependenciesMeta["@poe-platform/tesseract"]; }],
  ["unbound peer metadata", manifest => { manifest.peerDependenciesMeta = { other: { optional: false } }; }],
  ["missing current peer", manifest => { delete manifest.peerDependencies; }],
  ["empty current peer", manifest => { manifest.peerDependencies = {}; }],
  ...["dependencies", "optionalDependencies", "bundledDependencies", "bundleDependencies"].map(key => [key, manifest => { manifest[key] = { other: "1.0.0" }; }]),
]) test(`archive peer contract rejects ${name}`, () => {
  const manifest = archiveManifestFixture();
  change(manifest);
  assert.throws(() => distChecks.assertArchiveDependencyContract(manifest));
});

function memoryCopyFixture(extra = {}) {
  const source = "/owned/source";
  const destination = "/copied";
  const memory = createFsFromVolume(Volume.fromJSON({
    [`${source}/first.ts`]: "first",
    [`${source}/second.ts`]: "second",
    ...extra,
  }));
  memory.mkdirSync(destination);
  memory.mkdirSync("/another-copy");
  const reads = [], writes = [], observations = [];
  const listings = new Map();
  const fileSystem = {
    mkdirSync: memory.mkdirSync.bind(memory),
    lstatSync(path) {
      observations.push(path);
      const stat = memory.lstatSync(path);
      const directory = stat.isDirectory(), regular = stat.isFile(), symlink = stat.isSymbolicLink();
      return Object.assign(stat, { isDirectory: () => directory, isFile: () => regular, isSymbolicLink: () => symlink });
    },
    readdirSync(path) { listings.set(path, (listings.get(path) ?? 0) + 1); return memory.readdirSync(path); },
    readFileSync(path) { reads.push(path); return memory.readFileSync(path); },
    writeFileSync(path, bytes) { writes.push(path); memory.writeFileSync(path, bytes); },
  };
  return { source, destination, memory, reads, writes, observations, listings, fileSystem };
}

test("copy directory index reuses names while admitting and reading every payload freshly", () => {
  const fixture = memoryCopyFixture(Object.fromEntries(Array.from({ length: 32 }, (_, index) => [`/owned/source/extra-${index}.ts`, `${index}`])));
  const inventory = distChecks.copyRegularTree(fixture.source, fixture.destination, fixture.fileSystem);
  assert.equal(inventory.length, 34);
  assert.equal(fixture.reads.length, 34);
  assert.equal(fixture.writes.length, 34);
  for (const directory of ["/", "/owned", fixture.source]) {
    assert.equal(fixture.listings.get(directory), 1, directory);
    assert.ok(fixture.observations.filter(path => path === directory).length >= 34, directory);
  }
  for (const entry of inventory) assert.equal(digest(fixture.memory.readFileSync(join(fixture.destination, entry.path))), entry.sha256);
});

test("copy directory index accepts frozen filesystem capabilities without changing the caller", () => {
  const fixture = memoryCopyFixture();
  const inputs = Object.freeze(fixture.fileSystem);
  const descriptors = Object.getOwnPropertyDescriptors(inputs);
  assert.equal(distChecks.copyRegularTree(fixture.source, fixture.destination, inputs).length, 2);
  assert.deepEqual(Object.getOwnPropertyDescriptors(inputs), descriptors);
  assert.equal(fixture.reads.length, 2);
  assert.equal(fixture.writes.length, 2);
});

for (const field of ["dev", "ino", "mode", "nlink", "size", "mtimeMs", "ctimeMs"]) test(`copy directory index invalidates changed ${field} before reuse`, () => {
  const fixture = memoryCopyFixture();
  const metadata = fixture.fileSystem.lstatSync;
  fixture.fileSystem.lstatSync = path => {
    const stat = metadata(path);
    if (path === "/owned" && fixture.reads.length) stat[field] += 1;
    return stat;
  };
  assert.equal(distChecks.copyRegularTree(fixture.source, fixture.destination, fixture.fileSystem).length, 2);
  assert.equal(fixture.listings.get("/owned"), 2);
  assert.equal(fixture.reads.length, 2);
});

for (const field of ["dev", "ino", "mode", "nlink", "size", "mtimeMs", "ctimeMs"]) test(`copy directory index rejects source ${field} drift during listing before payload reads`, () => {
  const fixture = memoryCopyFixture();
  const metadata = fixture.fileSystem.lstatSync;
  fixture.fileSystem.lstatSync = path => {
    const stat = metadata(path);
    if (path === fixture.source && fixture.listings.has(path)) stat[field] += 1;
    return stat;
  };
  assert.throws(() => distChecks.copyRegularTree(fixture.source, fixture.destination, fixture.fileSystem), /directory identity changed/);
  assert.deepEqual(fixture.reads, []);
  assert.deepEqual(fixture.writes, []);
});

for (const field of ["dev", "ino", "mode"]) test(`copy directory index rejects outside ${field} replacement during listing`, () => {
  const fixture = memoryCopyFixture();
  const metadata = fixture.fileSystem.lstatSync;
  fixture.fileSystem.lstatSync = path => {
    const stat = metadata(path);
    if (path === "/owned" && fixture.listings.has(path)) stat[field] += 1;
    return stat;
  };
  assert.throws(() => distChecks.copyRegularTree(fixture.source, fixture.destination, fixture.fileSystem), /directory identity changed/);
  assert.deepEqual(fixture.reads, []);
});

for (const defect of ["rename", "ancestor-link", "leaf-link", "special"]) test(`copy directory index preserves fresh ${defect} rejection after a payload read`, () => {
  const fixture = memoryCopyFixture();
  const read = fixture.fileSystem.readFileSync;
  fixture.fileSystem.readFileSync = path => {
    const bytes = read(path);
    if (fixture.reads.length !== 1) return bytes;
    if (defect === "rename") fixture.memory.renameSync(fixture.source, "/owned/SOURCE");
    if (defect === "ancestor-link") {
      fixture.memory.renameSync("/owned", "/replaced");
      fixture.memory.symlinkSync("/replaced", "/owned");
    }
    if (defect === "leaf-link") {
      fixture.memory.unlinkSync(`${fixture.source}/second.ts`);
      fixture.memory.symlinkSync("first.ts", `${fixture.source}/second.ts`);
    }
    if (defect === "special") {
      const metadata = fixture.fileSystem.lstatSync;
      fixture.fileSystem.lstatSync = filename => {
        const stat = metadata(filename);
        if (filename === `${fixture.source}/second.ts`) { stat.mode += 1; stat.isFile = () => false; }
        return stat;
      };
    }
    return bytes;
  };
  assert.throws(() => distChecks.copyRegularTree(fixture.source, fixture.destination, fixture.fileSystem));
  assert.equal(fixture.reads.length, 1);
  assert.ok(fixture.writes.length <= 1);
});

test("copy directory index refreshes extra outside names without reusing membership", () => {
  const fixture = memoryCopyFixture();
  const metadata = fixture.fileSystem.lstatSync, listing = fixture.fileSystem.readdirSync;
  let observedExtra = false;
  fixture.fileSystem.lstatSync = path => {
    const stat = metadata(path);
    if (path === "/owned" && fixture.reads.length) stat.size += 1;
    return stat;
  };
  fixture.fileSystem.readdirSync = path => {
    const names = listing(path);
    if (path === "/owned" && fixture.reads.length) { observedExtra = true; return [...names, "unrelated"]; }
    return names;
  };
  assert.equal(distChecks.copyRegularTree(fixture.source, fixture.destination, fixture.fileSystem).length, 2);
  assert.equal(observedExtra, true);
  assert.equal(fixture.listings.get("/owned"), 2);
});

test("copy directory index rejects canonical spelling drift from an invalidated listing", () => {
  const fixture = memoryCopyFixture();
  const metadata = fixture.fileSystem.lstatSync, listing = fixture.fileSystem.readdirSync;
  fixture.fileSystem.lstatSync = path => {
    const stat = metadata(path);
    if (path === "/owned" && fixture.reads.length) stat.mtimeMs += 1;
    return stat;
  };
  fixture.fileSystem.readdirSync = path => {
    const names = listing(path);
    return path === "/owned" && fixture.reads.length ? names.map(name => name === "source" ? "SOURCE" : name) : names;
  };
  assert.throws(() => distChecks.copyRegularTree(fixture.source, fixture.destination, fixture.fileSystem), /spelling/);
  assert.equal(fixture.reads.length, 1);
});

for (const field of ["nlink", "size", "mtimeMs", "ctimeMs"]) for (const defect of ["none", "canonical alias", "child-link"]) test(`copy directory index bounds unrelated ancestor ${field} churn and retains ${defect} admission`, () => {
  const fixture = memoryCopyFixture();
  const metadata = fixture.fileSystem.lstatSync, listing = fixture.fileSystem.readdirSync;
  fixture.fileSystem.lstatSync = path => {
    const stat = metadata(path);
    if (path === "/owned") stat[field] += fixture.listings.get(path) ?? 0;
    if (path === fixture.source && fixture.listings.get("/owned") === 3 && defect === "child-link") stat.isDirectory = () => false;
    return stat;
  };
  fixture.fileSystem.readdirSync = path => {
    const names = listing(path);
    return path === "/owned" && fixture.listings.get(path) === 3 && defect === "canonical alias" ? ["SOURCE"] : names;
  };
  if (defect === "none") {
    assert.equal(distChecks.copyRegularTree(fixture.source, fixture.destination, fixture.fileSystem).length, 2);
    assert.equal(fixture.listings.get("/owned") % 3, 0);
  } else {
    assert.throws(() => distChecks.copyRegularTree(fixture.source, fixture.destination, fixture.fileSystem), /spelling|regular directory/);
    assert.equal(fixture.listings.get("/owned"), 3);
    assert.deepEqual(fixture.reads, []);
  }
});

test("copy directory index is invocation-local and never reuses source bytes or receipts", () => {
  const fixture = memoryCopyFixture();
  const before = distChecks.copyRegularTree(fixture.source, fixture.destination, fixture.fileSystem);
  fixture.memory.writeFileSync(`${fixture.source}/first.ts`, "other");
  fixture.memory.writeFileSync(`${fixture.source}/new.ts`, "new");
  const after = distChecks.copyRegularTree(fixture.source, "/another-copy", fixture.fileSystem);
  assert.deepEqual(after.map(entry => entry.path), ["first.ts", "new.ts", "second.ts"]);
  assert.equal(fixture.listings.get("/"), 2);
  assert.equal(fixture.reads.length, 5);
  assert.equal(fixture.writes.length, 5);
  assert.equal(before[0].sha256, digest("first"));
  assert.equal(after[0].sha256, digest("other"));
  assert.equal(fixture.memory.readFileSync(`${fixture.destination}/first.ts`, "utf8"), "first");
});

test("copy directory index never caches incomplete identity fields", () => {
  for (const field of ["dev", "ino", "mode", "nlink", "size", "mtimeMs", "ctimeMs"]) for (const value of [undefined, NaN, Infinity]) {
    const fixture = memoryCopyFixture();
    const metadata = fixture.fileSystem.lstatSync;
    fixture.fileSystem.lstatSync = path => {
      const stat = metadata(path);
      if (path === "/owned") stat[field] = value;
      return stat;
    };
    assert.equal(distChecks.copyRegularTree(fixture.source, fixture.destination, fixture.fileSystem).length, 2);
    assert.ok(fixture.listings.get("/owned") > 2, field);
  }
});

for (const limit of ["names", "characters", "aggregate names", "aggregate characters"]) test(`copy directory index bounds ${limit} without skipping admission`, () => {
  const fixture = memoryCopyFixture();
  const listing = fixture.fileSystem.readdirSync;
  const aggregate = limit.startsWith("aggregate");
  const padding = limit.endsWith("names") ? Array.from({ length: aggregate ? 17000 : 32769 }, (_, index) => `sibling-${index}`) : ["s".repeat(aggregate ? 530000 : 1048577)];
  fixture.fileSystem.readdirSync = path => {
    const names = listing(path);
    return path === "/owned" || aggregate && path === "/" ? [...names, ...padding] : names;
  };
  assert.equal(distChecks.copyRegularTree(fixture.source, fixture.destination, fixture.fileSystem).length, 2);
  assert.ok(fixture.listings.get("/owned") > 2);
  assert.equal(fixture.reads.length, 2);
});

test("copy directory index rereads directories evicted by its entry bound", () => {
  const fixture = memoryCopyFixture(Object.fromEntries(Array.from({ length: 257 }, (_, index) => [`/owned/source/branch-${String(index).padStart(3, "0")}/input.ts`, "owned"])));
  const inventory = distChecks.copyRegularTree(fixture.source, fixture.destination, fixture.fileSystem);
  assert.equal(inventory.length, 259);
  assert.equal(fixture.reads.length, 259);
  assert.equal(fixture.writes.length, 259);
  assert.ok(fixture.listings.get(`${fixture.source}/branch-000`) > 1);
});

test("copy directory index does not retain oversized empty directory spelling", () => {
  const fixture = memoryCopyFixture();
  const source = `/owned/${"s".repeat(1048577)}`;
  fixture.memory.mkdirSync(source);
  assert.deepEqual(distChecks.copyRegularTree(source, fixture.destination, fixture.fileSystem), []);
  assert.deepEqual(fixture.reads, []);
  assert.deepEqual(fixture.writes, []);
});

for (const operation of ["lstatSync", "readdirSync"]) for (const failure of [0, new Error("owned invalidation error")]) test(`copy directory index propagates ${operation} ${failure === 0 ? "falsey" : "I/O"} invalidation failure`, () => {
  const fixture = memoryCopyFixture();
  const metadata = fixture.fileSystem.lstatSync, original = fixture.fileSystem[operation];
  fixture.fileSystem.lstatSync = path => {
    const stat = metadata(path);
    if (path === "/owned" && fixture.reads.length) stat.ctimeMs += 1;
    return stat;
  };
  const wrapped = fixture.fileSystem[operation];
  fixture.fileSystem[operation] = path => {
    if (path === "/owned" && fixture.reads.length) throw failure;
    return (operation === "lstatSync" ? wrapped : original)(path);
  };
  let caught = false;
  try { distChecks.copyRegularTree(fixture.source, fixture.destination, fixture.fileSystem); }
  catch (error) { caught = true; assert.equal(error, failure); }
  assert.equal(caught, true);
  assert.equal(fixture.reads.length, 1);
});

function withCopyRoot(run) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "safe-bash-copy-admission-")));
  const source = join(directory, "source");
  const destination = join(directory, "copy");
  mkdirSync(source);
  writeFileSync(join(source, "payload.ts"), "owned payload");
  const reads = [];
  const writes = [];
  const fileSystem = {
    lstatSync, readdirSync, mkdirSync,
    readFileSync(path) { reads.push(path); return readFileSync(path); },
    writeFileSync(path, bytes) { writes.push(path); writeFileSync(path, bytes); },
  };
  try { run({ directory, source, destination, fileSystem, reads, writes }); }
  finally { rmSync(directory, { recursive: true, force: true }); }
}

test("copy admission accepts canonical tool-layout roots and exact returned inventory", () => withCopyRoot(({ source, destination, fileSystem, reads, writes }) => {
  mkdirSync(join(source, "lib"));
  writeFileSync(join(source, "lib", "tool.js"), "export {};\n");
  writeFileSync(join(source, "package.json"), '{"name":"owned-tool"}');
  const inventory = distChecks.copyRegularTree(source, destination, fileSystem);
  assert.deepEqual(inventory.map(entry => entry.path).sort(), ["lib/tool.js", "package.json", "payload.ts"]);
  assert.equal(reads.length, 3);
  assert.equal(writes.length, 3);
  for (const entry of inventory) {
    const bytes = readFileSync(join(destination, entry.path));
    assert.equal(entry.bytes, bytes.length);
    assert.equal(entry.sha256, digest(bytes));
    assert.deepEqual(bytes, readFileSync(join(source, entry.path)));
  }
}));

for (const placement of ["root", "ancestor", "directory", "leaf"]) test(`copy admission rejects ${placement} symlinks before payload reads`, () => withCopyRoot(({ directory, source, destination, fileSystem, reads, writes }) => {
  let supplied = source;
  if (placement === "root") { supplied = join(directory, "alias"); symlinkSync(source, supplied); }
  if (placement === "ancestor") { const alias = join(directory, "alias"); symlinkSync(directory, alias); supplied = join(alias, "source"); }
  if (placement === "directory") symlinkSync(source, join(source, "nested"));
  if (placement === "leaf") symlinkSync(join(source, "payload.ts"), join(source, "linked.ts"));
  assert.throws(() => distChecks.copyRegularTree(supplied, destination, fileSystem));
  assert.deepEqual(reads, []);
  assert.deepEqual(writes, []);
}));

test("copy admission rejects root traversal, spelling and case aliases before payload reads", () => withCopyRoot(({ source, destination, fileSystem, reads, writes }) => {
  for (const supplied of [source + "/../source", source + "/.", source + "/", source.replace("/source", "//source"), source.replace("/source", "/SOURCE"), relative("/", source)]) {
    assert.throws(() => distChecks.copyRegularTree(supplied, destination, fileSystem));
    assert.deepEqual(reads, [], supplied);
    assert.deepEqual(writes, [], supplied);
  }
}));

test("explicit native tool hardlink admission copies independent bytes and still rejects other links", () => {
  const volume = Volume.fromJSON({ "/source/bin/esbuild": "binary", "/source/package.json": "{}" });
  const fileSystem = createFsFromVolume(volume);
  fileSystem.linkSync("/source/bin/esbuild", "/npm-esbuild");
  const files = distChecks.copyRegularTree("/source", "/destination", fileSystem, ["bin/esbuild"]);
  assert.equal(files.length, 2);
  assert.equal(fileSystem.lstatSync("/destination/bin/esbuild").nlink, 1);
  fileSystem.writeFileSync("/npm-esbuild", "changed");
  assert.equal(fileSystem.readFileSync("/destination/bin/esbuild", "utf8"), "binary");
  fileSystem.linkSync("/source/package.json", "/shared-manifest");
  assert.throws(() => distChecks.copyRegularTree("/source", "/another", fileSystem, ["bin/esbuild"]), /single-link/);
});

test("admitted native tool hardlinks retain copy identity checks", () => {
  const volume = Volume.fromJSON({ "/source/bin/esbuild": "binary" });
  const fileSystem = createFsFromVolume(volume);
  fileSystem.linkSync("/source/bin/esbuild", "/npm-esbuild");
  const read = fileSystem.readFileSync.bind(fileSystem);
  fileSystem.readFileSync = path => {
    const bytes = read(path);
    fileSystem.writeFileSync("/npm-esbuild", "changed binary");
    return bytes;
  };
  assert.throws(() => distChecks.copyRegularTree("/source", "/destination", fileSystem, ["bin/esbuild"]), /identity changed/);
  assert.equal(fileSystem.existsSync("/destination/bin/esbuild"), false);
});

test("copy admission rejects hardlinked leaves before every payload read", () => withCopyRoot(({ source, destination, directory, fileSystem, reads, writes }) => {
  linkSync(join(source, "payload.ts"), join(directory, "outside-link.ts"));
  assert.throws(() => distChecks.copyRegularTree(source, destination, fileSystem), /single-link/);
  assert.deepEqual(reads, []);
  assert.deepEqual(writes, []);
}));

for (const defect of ["special", "oversize"]) test(`copy admission rejects ${defect} leaf metadata before payload reads`, () => withCopyRoot(({ source, destination, fileSystem, reads, writes }) => {
  const filename = join(source, "payload.ts");
  fileSystem.lstatSync = path => {
    const stat = lstatSync(path);
    if (path !== filename) return stat;
    if (defect === "special") stat.isFile = () => false;
    else stat.size = 32 * 1024 * 1024 + 1;
    return stat;
  };
  assert.throws(() => distChecks.copyRegularTree(source, destination, fileSystem));
  assert.deepEqual(reads, []);
  assert.deepEqual(writes, []);
}));

test("copy admission rejects same-tree folded path collisions before payload reads", () => withCopyRoot(({ source, destination, fileSystem, reads, writes }) => {
  fileSystem.readdirSync = path => path === source ? ["payload.ts", "PAYLOAD.ts"] : readdirSync(path);
  assert.throws(() => distChecks.copyRegularTree(source, destination, fileSystem), /copy case alias/);
  assert.deepEqual(reads, []);
  assert.deepEqual(writes, []);
}));

test("copy admission rejects nonliteral enumerated entries before payload reads", () => withCopyRoot(({ source, destination, fileSystem, reads, writes }) => {
  fileSystem.readdirSync = path => path === source ? ["@(payload|frozen).ts"] : readdirSync(path);
  assert.throws(() => distChecks.copyRegularTree(source, destination, fileSystem), /nonliteral/);
  assert.deepEqual(reads, []);
  assert.deepEqual(writes, []);
}));

for (const timing of ["before", "after"]) test(`copy admission rejects leaf identity drift ${timing} payload read before publication`, () => withCopyRoot(({ source, destination, fileSystem, reads, writes }) => {
  let observations = 0;
  fileSystem.lstatSync = path => {
    const stat = lstatSync(path);
    if (path === join(source, "payload.ts")) {
      observations++;
      if ((timing === "before" && observations > 1) || (timing === "after" && reads.length)) stat.ino++;
    }
    return stat;
  };
  assert.throws(() => distChecks.copyRegularTree(source, destination, fileSystem), /identity changed/);
  assert.equal(reads.length, timing === "before" ? 0 : 1);
  assert.deepEqual(writes, []);
}));

test("copy admission preserves payload read error identity without publication", () => withCopyRoot(({ source, destination, fileSystem, writes }) => {
  const failure = new Error("owned copy read failure");
  fileSystem.readFileSync = () => { throw failure; };
  assert.throws(() => distChecks.copyRegularTree(source, destination, fileSystem), error => error === failure);
  assert.deepEqual(writes, []);
}));

function syntheticDist(entries) {
  const records = new Map([["", { kind: "directory" }], ["dist", { kind: "directory" }]]);
  for (const [path, record] of entries) {
    const parts = path.split("/");
    for (let index = 1; index < parts.length; index += 1) records.set(parts.slice(0, index).join("/"), { kind: "directory" });
    records.set(path, typeof record === "string" ? { bytes: Buffer.from(record), kind: "file" } : record);
  }
  const reads = [];
  const fileSystem = {
    readdirSync(directory, options) {
      if (directory === "/") return ["synthetic-package"];
      const local = relative("/synthetic-package", directory);
      const names = [...records.keys()].filter(path => path !== "" && dirname(path) === (local || ".")).map(path => path.split("/").at(-1)).reverse();
      return options?.withFileTypes ? names.map(name => ({ name, ...fileSystem.lstatSync(join(directory, name)) })) : names;
    },
    lstatSync(filename) {
      if (filename === "/") return { isDirectory: () => true, isFile: () => false, size: 0 };
      const record = records.get(relative("/synthetic-package", filename));
      assert.ok(record, `unexpected synthetic metadata request: ${filename}`);
      return { isDirectory: () => record.kind === "directory", isFile: () => record.kind === "file", isSymbolicLink: () => record.kind === "symlink", size: record.size ?? record.bytes?.length ?? 0 };
    },
    readFileSync(filename) {
      reads.push(relative("/synthetic-package", filename));
      return records.get(relative("/synthetic-package", filename)).bytes;
    },
  };
  return { records, reads, fileSystem };
}

function peerSnapshot() {
  const committed = new Map([["package.json", Buffer.from('{"name":"poe-code"}')], [`${packagePrefix}/package.json`, Buffer.from('{"name":"@poe-platform/safe-bash"}')]]);
  const peerBytes = new Map([["package.json", committed.get("package.json")], ["packages/safe-fs/dist/index.d.ts", Buffer.from("export interface Canonical {}")], ["dist/shared/safe-js/safe-fs.js", Buffer.from('export { identity } from "./shared.js";')], ["dist/shared/safe-js/shared.js", Buffer.from("export const identity = {};")]]);
  const peer = { files: [...peerBytes].map(([path, bytes]) => ({ path, sha256: digest(bytes) })) };
  const entries = new Map(committed);
  for (const [path, bytes] of peerBytes) {
    entries.set(path, bytes);
    entries.set(`${packagePrefix}/node_modules/poe-code/${path}`, bytes);
  }
  const fixture = syntheticDist([...entries].map(([path, bytes]) => [path, { kind: "file", bytes: Buffer.from(bytes) }]));
  const check = () => assertSnapshotInputs("/synthetic-package", committed, { peer, fileSystem: fixture.fileSystem });
  return { ...fixture, committed, peer, check };
}

for (const route of ["poe-code/agent-spawn", "poe-code/pipeline"]) test(`committed peer imports parse only captured source bytes: ${route}`, () => {
  const bytes = Buffer.from(`export { value } from "${route}"; export type { Value } from "${route}"; import "node:path";`);
  const committed = new Map([[`${packagePrefix}/src/not-in-live-checkout.ts`, bytes], [`${packagePrefix}/tests/ignored.ts`, Buffer.from('import "poe-code/private";')], ["packages/other/src/ignored.ts", Buffer.from('import "poe-code/other";')]]);
  assert.deepEqual(verifier.committedPeerImports(committed, ts), [route]);
  assert.equal(committed.get(`${packagePrefix}/src/not-in-live-checkout.ts`), bytes);
});

test("checkout public peer bindings preserve identity without claiming published qualification", async () => {
  const manifest = archiveManifestFixture();
  await withRepository(({ root, peerFiles }) => {
    root.exports["./safe-fs/core"] = { types: "./dist/types/safe-fs/core.d.ts", import: "./dist/shared/safe-js/safe-fs.js" };
    root.imports = { "#safe-fs-s3-request": { types: "./dist/types/safe-fs/fs/s3/http/request-node.d.ts", default: "./dist/shared/safe-js/safe-fs.js" } };
    peerFiles.set("dist/types/safe-fs/core.d.ts", 'export type { Private } from "#safe-fs-s3-request";\n');
    peerFiles.set("dist/types/safe-fs/fs/s3/http/request-node.d.ts", 'export interface Private {}\n');
  }, async fixture => {
  const root = join(fixture.repository, packagePrefix);
  const binding = createPeerBinding(root, manifest, new Map(), ["poe-code/safe-fs/core"]);
  assert.equal(binding.profile, "checkout-root");
  assert.equal(binding.qualification, "integrated checkout; not published peer-range satisfaction");
  assert.equal(binding.integrity, null);
  assert.equal(binding.exports["./safe-fs"].import, "./dist/shared/safe-js/safe-fs.js");
  assert.equal(binding.publicEntries.get("poe-code/safe-fs/core"), "dist/types/safe-fs/core.d.ts");
  assert.equal(binding.privateEntries.get("#safe-fs-s3-request"), "dist/types/safe-fs/fs/s3/http/request-node.d.ts");
  assert.ok(binding.declarations.has("dist/types/safe-fs/fs/s3/http/request-node.d.ts"));
  assert.throws(() => createPeerBinding(root, manifest, new Map(), ["poe-code/private"]), /explicit public type export/);
  });
});

for (const route of ["poe-code/safe-fs", "poe-code/safe-fs/core", "poe-code/private"]) test(`packed consumer admits only authenticated peer public routes: ${route}`, () => {
  const files = {
    "node_modules/@poe-platform/safe-bash/package.json": '{"type":"module"}',
    "node_modules/@poe-platform/safe-bash/dist/index.js": `export { value } from "${route}";`,
    "node_modules/@poe-platform/safe-bash/dist/fs/s3/http/index.js": "export {};",
    "node_modules/poe-code/package.json": '{"type":"module"}',
    "node_modules/poe-code/dist/shared/safe-js/safe-fs.js": "export const value = 1;",
    "node_modules/poe-code/dist/shared/safe-js/safe-fs-core.js": 'export { value } from "./shared.js";',
    "node_modules/poe-code/dist/shared/safe-js/shared.js": "export const value = 1;",
  };
  const io = createFsFromVolume(Volume.fromJSON(Object.fromEntries(Object.entries(files).map(([path, bytes]) => [`/consumer/${path}`, bytes]))));
  const peer = { entries: { "poe-code/safe-fs": "dist/shared/safe-js/safe-fs.js", "poe-code/safe-fs/core": "dist/shared/safe-js/safe-fs-core.js" },
    files: Object.entries(files).filter(([path]) => path.startsWith("node_modules/poe-code/")).map(([path, bytes]) => ({ path: path.slice("node_modules/poe-code/".length), sha256: digest(bytes) })) };
  const packed = Object.keys(files).filter(path => path.startsWith("node_modules/@poe-platform/safe-bash/")).map(path => path.slice("node_modules/@poe-platform/safe-bash/".length));
  const bind = () => verifier.bindPackedConsumer("/consumer", packed, peer, { publicEntries: new Map(), declarations: new Map() }, ts, io);
  if (route === "poe-code/private") assert.throws(bind, /Unbound runtime dependency/);
  else {
    const binding = bind();
    assert.equal(binding.entries[route], `node_modules/poe-code/${peer.entries[route]}`);
    assert.equal(binding.edges["node_modules/@poe-platform/safe-bash/dist/index.js"][route], binding.entries[route]);
    assert.equal(binding.edges[binding.entries["poe-code/safe-fs/core"]]["./shared.js"], "node_modules/poe-code/dist/shared/safe-js/shared.js");
    io.writeFileSync("/consumer/node_modules/poe-code/dist/shared/safe-js/shared.js", "changed");
    assert.throws(bind, /Runtime input drift/);
  }
});

test("packed runtime binds conditional private imports to authenticated package files", () => {
  const prefix = "node_modules/@poe-platform/safe-bash/";
  const files = {
    [prefix + "package.json"]: JSON.stringify({ imports: { "#crypto": { types: "./src/crypto.ts", browser: "./dist/unavailable.js", default: "./dist/crypto.js" } } }),
    [prefix + "dist/index.js"]: 'export { value } from "#crypto";',
    [prefix + "dist/fs/s3/http/index.js"]: "export {};",
    [prefix + "dist/crypto.js"]: "export const value = 1;",
    "node_modules/poe-code/package.json": "{}",
  };
  const io = createFsFromVolume(Volume.fromJSON(Object.fromEntries(Object.entries(files).map(([path, bytes]) => ["/consumer/" + path, bytes]))));
  const packed = Object.keys(files).filter(path => path.startsWith(prefix)).map(path => path.slice(prefix.length));
  const peer = { entries: {}, files: [{ path: "package.json", sha256: digest("{}") }] };
  const bind = () => verifier.bindPackedConsumer("/consumer", packed, peer, { publicEntries: new Map(), declarations: new Map() }, ts, io);
  const binding = bind();
  assert.equal(binding.edges[prefix + "dist/index.js"]["#crypto"], prefix + "dist/crypto.js");
  assert.deepEqual(binding.edges[prefix + "dist/crypto.js"], {});
  for (const target of ["./dist/missing.js", "../poe-code/package.json", "./dist/../crypto.js", "poe-code/private", null]) {
    io.writeFileSync("/consumer/" + prefix + "package.json", JSON.stringify({ imports: { "#crypto": target } }));
    assert.throws(bind, /Unbound runtime|private import|literal|outside authenticated/);
  }
  io.writeFileSync("/consumer/" + prefix + "package.json", "{}");
  assert.throws(bind, /Unbound runtime dependency/);
});

test("peer snapshot accepts unchanged committed inputs without a peer", () => {
  const committed = new Map([["package.json", Buffer.from("committed")]]);
  const fixture = syntheticDist([["package.json", "committed"]]);
  assertSnapshotInputs("/synthetic-package", committed, { fileSystem: fixture.fileSystem });
  assert.deepEqual(fixture.reads, ["package.json"]);
});

test("op build dependency capture rejects added files and symlinks before payload reads", () => {
  const io = createFsFromVolume(Volume.fromJSON({ "/dependency/package.json": "{}", "/dependency/lib/index.js": "export {};" }));
  const expected = [{ path: "package.json", sha256: digest("{}") }, { path: "lib/index.js", sha256: digest("export {};") }];
  const fileSystem = { readdirSync: io.readdirSync.bind(io), lstatSync: io.lstatSync.bind(io), readFileSync: io.readFileSync.bind(io) };
  verifier.assertOpBuildDependency("/dependency", expected, fileSystem);
  let reads = 0;
  fileSystem.readFileSync = () => { reads++; assert.fail("unadmitted payload read"); };
  io.writeFileSync("/dependency/lib/extra.js", "unbound");
  assert.throws(() => verifier.assertOpBuildDependency("/dependency", expected, fileSystem), /inventory drift/);
  assert.equal(reads, 0);
  io.unlinkSync("/dependency/lib/extra.js");
  io.symlinkSync("index.js", "/dependency/lib/alias.js");
  assert.throws(() => verifier.assertOpBuildDependency("/dependency", expected, fileSystem), /dependency symlink/);
  assert.equal(reads, 0);
});

test("snapshot binds generated op output without excluding its directory or accepting drift", () => {
  const path = "packages/safe-bash-command-op/dist/index.d.ts";
  const fixture = syntheticDist([["package.json", "committed"], [path, "built"]]);
  const committed = new Map([["package.json", Buffer.from("committed")]]);
  const generated = [{ path, sha256: digest("built") }];
  const check = () => assertSnapshotInputs("/synthetic-package", committed, { generated, fileSystem: fixture.fileSystem });
  check();
  fixture.records.get(path).bytes = Buffer.from("drift");
  assert.throws(check, /snapshot input changed/);
  fixture.records.get(path).bytes = Buffer.from("built");
  fixture.records.set("packages/safe-bash-command-op/dist/unbound.js", { kind: "file", bytes: Buffer.from("extra") });
  assert.throws(check, /snapshot contains missing or new committed inputs/);
});

test("peer snapshot accepts the exact authenticated union at both destinations without rebasing committed inputs", () => {
  const fixture = peerSnapshot();
  const original = [...fixture.committed].map(([path, bytes]) => [path, Buffer.from(bytes)]);
  fixture.check();
  assert.equal(fixture.reads.length, 9);
  assert.deepEqual([...fixture.committed], original);
});

test("peer snapshot accepts an equal-byte committed overlap", () => {
  const fixture = peerSnapshot();
  const path = "dist/shared/safe-js/shared.js";
  fixture.committed.set(path, Buffer.from(fixture.records.get(path).bytes));
  fixture.check();
  assert.equal(fixture.reads.length, 9);
});

test("peer snapshot does not admit staged files without the authenticated peer binding", () => {
  const fixture = peerSnapshot();
  assert.throws(() => assertSnapshotInputs("/synthetic-package", fixture.committed, { fileSystem: fixture.fileSystem }), /snapshot contains missing or new committed inputs/);
  assert.deepEqual(fixture.reads, []);
});

test("peer snapshot does not rebaseline a later staged-peer mutation", () => {
  const fixture = peerSnapshot();
  fixture.check();
  fixture.records.get(`${packagePrefix}/node_modules/poe-code/dist/shared/safe-js/shared.js`).bytes = Buffer.from("later mutation");
  assert.throws(fixture.check, /snapshot input changed/);
});

test("peer snapshot retains only the existing root tools and Bash output exclusions", () => {
  const fixture = peerSnapshot();
  for (const directory of ["node_modules", `${packagePrefix}/dist`]) {
    fixture.records.set(directory, { kind: "directory" });
    fixture.records.set(`${directory}/output.js`, { kind: "file", bytes: Buffer.from("generated") });
  }
  fixture.check();
  assert.equal(fixture.reads.length, 9);
  assert.equal(fixture.reads.some(path => path.endsWith("/output.js")), false);
  fixture.records.set(`${packagePrefix}/node_modules/unbound.js`, { kind: "file", bytes: Buffer.from("unbound") });
  assert.throws(fixture.check, /snapshot contains missing or new committed inputs/);
});

test("peer snapshot retains the per-input size bound before reading a peer leaf", () => {
  const fixture = peerSnapshot();
  const path = "dist/shared/safe-js/shared.js";
  fixture.records.get(path).size = 16 * 1024 * 1024 + 1;
  assert.throws(fixture.check, /unadmitted type-input file or size/);
  assert.equal(fixture.reads.includes(path), false);
});

test("peer snapshot rejects conflicting authority before payload reads", () => {
  const fixture = peerSnapshot();
  fixture.committed.set("dist/shared/safe-js/shared.js", Buffer.from("different committed bytes"));
  assert.throws(fixture.check, /snapshot authority conflict/);
  assert.deepEqual(fixture.reads, []);
});

for (const path of [`${packagePrefix}/package.json`, "dist/shared/safe-js/shared.js", `${packagePrefix}/node_modules/poe-code/dist/shared/safe-js/shared.js`]) test(`peer snapshot rejects changed bytes at ${path}`, () => {
  const fixture = peerSnapshot();
  fixture.records.get(path).bytes = Buffer.from("tampered");
  assert.throws(fixture.check, /snapshot input changed/);
});

for (const path of ["dist/shared/safe-js/shared.js", `${packagePrefix}/node_modules/poe-code/dist/shared/safe-js/shared.js`]) test(`peer snapshot rejects missing member at ${path}`, () => {
  const fixture = peerSnapshot();
  fixture.records.delete(path);
  assert.throws(fixture.check, /snapshot contains missing or new committed inputs/);
  assert.deepEqual(fixture.reads, []);
});

for (const path of ["foreign.js", "dist/shared/safe-js/foreign.js", `${packagePrefix}/node_modules/poe-code/foreign.js`]) test(`peer snapshot rejects foreign addition at ${path}`, () => {
  const fixture = peerSnapshot();
  fixture.records.set(path, { kind: "file", bytes: Buffer.from("foreign") });
  assert.throws(fixture.check, /snapshot contains missing or new committed inputs/);
  assert.deepEqual(fixture.reads, []);
});

for (const path of ["dist/shared/safe-js", "dist/shared/safe-js/shared.js", `${packagePrefix}/node_modules/poe-code`]) test(`peer snapshot rejects symlink at ${path} before payload reads`, () => {
  const fixture = peerSnapshot();
  fixture.records.get(path).kind = "symlink";
  assert.throws(fixture.check, /snapshot input symlink/);
  assert.deepEqual(fixture.reads, []);
});

for (const failure of [undefined, null, false, 0, ""]) test(`peer snapshot preserves read failure identity ${String(failure)}`, () => {
  const fixture = peerSnapshot();
  fixture.fileSystem.readFileSync = () => { throw failure; };
  let caught = false;
  try { fixture.check(); } catch (error) { caught = true; assert.equal(error, failure); }
  assert.equal(caught, true);
});

test("dist continuity captures an immutable full-path ordered baseline bound to the selected archive", () => {
  const fixture = syntheticDist([["dist/z.js", "z"], ["dist/a/index.js", "a"], ["dist/a-b.js", "b"], ["dist/commands/yq/query.js", "query"]]);
  const identity = { sourceCommit: "1".repeat(40), archiveSha256: "2".repeat(64) };
  const baseline = distChecks.captureDistBaseline("/synthetic-package", identity, fixture.fileSystem);
  assert.deepEqual(baseline, { ...identity, files: [
    { path: "dist/a-b.js", sha256: digest("b") },
    { path: "dist/a/index.js", sha256: digest("a") },
    { path: "dist/commands/yq/query.js", sha256: digest("query") },
    { path: "dist/z.js", sha256: digest("z") },
  ] });
  assert.equal(Object.isFrozen(baseline), true);
  assert.equal(Object.isFrozen(baseline.files), true);
  for (const entry of baseline.files) assert.equal(Object.isFrozen(entry), true);
  assert.throws(() => { baseline.files[0].sha256 = "0".repeat(64); }, TypeError);
  assert.throws(() => { baseline.files.reverse(); }, TypeError);
  identity.sourceCommit = "3".repeat(40);
  assert.equal(baseline.sourceCommit, "1".repeat(40));
  distChecks.assertDistContinuity(baseline, distChecks.readDistInventory("/synthetic-package", fixture.fileSystem), { sourceCommit: "1".repeat(40), archiveSha256: "2".repeat(64) });
  assert.equal(fixture.reads.length, 8);
});

test("dist continuity refuses bytes, membership, ordering, root and selected-identity drift", () => {
  const fixture = syntheticDist([["dist/index.js", "runtime"], ["dist/index.d.ts", "types"]]);
  const identity = { sourceCommit: "1".repeat(40), archiveSha256: "2".repeat(64) };
  const baseline = distChecks.captureDistBaseline("/synthetic-package", identity, fixture.fileSystem);
  const files = baseline.files.map(entry => ({ ...entry }));
  for (const changed of [files.slice(1), [...files, { path: "dist/new.js", sha256: digest("new") }], [...files].reverse(), [files[0], files[0]], files.map(entry => ({ ...entry, path: entry.path.slice(5) })), files.map(entry => ({ ...entry, sha256: digest("changed") }))]) {
    assert.throws(() => distChecks.assertDistContinuity(baseline, changed, identity), /dist continuity/);
  }
  for (const changed of [{ ...identity, sourceCommit: "3".repeat(40) }, { ...identity, archiveSha256: "4".repeat(64) }]) {
    assert.throws(() => distChecks.assertDistContinuity(baseline, files, changed), /dist continuity/);
  }
  fixture.records.get("dist/index.js").bytes = Buffer.from("changed");
  assert.throws(() => distChecks.assertDistContinuity(baseline, distChecks.readDistInventory("/synthetic-package", fixture.fileSystem), identity), /dist continuity/);
  assert.equal(baseline.files[1].sha256, digest("runtime"));
});

test("dist inventory denies held aliases, nonliteral paths and nonregular ancestors before any content reads", () => {
  assert.equal(typeof distChecks.readDistInventory, "function");
  for (const path of ["dist/commands/xan/design-evidence/blocked.js", "dist/commands/XAN/design-evidence/blocked.js", "dist/@(current|frozen).js", "dist/../escape.js", "dist/link.js", "dist/nonregular", "dist/alias/index.js", "dist/A.js"]) {
    const fixture = syntheticDist([["dist/good.js", "admitted"], ["dist/a.js", "lowercase"], [path, "must not read"]]);
    if (path === "dist/link.js" || path === "dist/nonregular") fixture.records.get(path).kind = "nonregular";
    if (path === "dist/alias/index.js") fixture.records.get("dist/alias").kind = "symlink";
    assert.throws(() => distChecks.readDistInventory("/synthetic-package", fixture.fileSystem));
    assert.deepEqual(fixture.reads, [], path);
  }
  for (const root of ["", "dist"]) {
    const fixture = syntheticDist([["dist/good.js", "admitted"]]);
    fixture.records.get(root).kind = "symlink";
    assert.throws(() => distChecks.readDistInventory("/synthetic-package", fixture.fileSystem));
    assert.deepEqual(fixture.reads, []);
  }
});

test("dist inventory enforces file, aggregate, entry and depth bounds before content reads", () => {
  const tooLarge = { kind: "file", size: 32 * 1024 * 1024 + 1 };
  const cases = [
    [["dist/large.js", tooLarge]],
    Array.from({ length: 5 }, (_, index) => [`dist/large-${index}.js`, { kind: "file", size: 32 * 1024 * 1024 }]),
    Array.from({ length: 10000 }, (_, index) => [`dist/entry-${index}.js`, ""]),
    [[`dist/${"deep/".repeat(64)}index.js`, ""]],
  ];
  for (const entries of cases) {
    const fixture = syntheticDist(entries);
    assert.throws(() => distChecks.readDistInventory("/synthetic-package", fixture.fileSystem), /dist .*budget/);
    assert.deepEqual(fixture.reads, []);
  }
  const fixture = syntheticDist([["dist/drift.js", { kind: "file", size: 1, bytes: Buffer.from("changed after metadata") }]]);
  assert.throws(() => distChecks.readDistInventory("/synthetic-package", fixture.fileSystem), /dist .*size/);
  assert.deepEqual(fixture.reads, ["dist/drift.js"]);
});

function withDistRoot(run) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "safe-bash-dist-root-")));
  const root = join(directory, "package");
  mkdirSync(join(root, "dist", "nested"), { recursive: true });
  writeFileSync(join(root, "dist", "index.js"), "export {};\n");
  writeFileSync(join(root, "dist", "index.d.ts"), "");
  writeFileSync(join(root, "dist", "nested", "asset.json"), "{}");
  const reads = [];
  const fileSystem = { lstatSync, readdirSync, readFileSync(filename) { reads.push(filename); return readFileSync(filename); } };
  try { run({ directory, root, reads, fileSystem }); }
  finally { rmSync(directory, { recursive: true, force: true }); }
}

test("dist root canonical ancestry admits all regular payloads", () => withDistRoot(({ root, reads, fileSystem }) => {
  const files = distChecks.readDistInventory(root, fileSystem);
  assert.deepEqual(files.map(entry => entry.path), ["dist/index.d.ts", "dist/index.js", "dist/nested/asset.json"]);
  assert.equal(files[0].sha256, digest(""));
  assert.equal(reads.length, 3);
}));

test("dist root ancestor symlink is refused with zero payload reads", () => withDistRoot(({ directory, reads, fileSystem }) => {
  const alias = join(directory, "ancestor-alias");
  symlinkSync(directory, alias, "dir");
  assert.throws(() => distChecks.readDistInventory(join(alias, "package"), fileSystem), /dist root/);
  assert.equal(reads.length, 0);
}));

test("dist root literal traversal and spelling are refused with zero payload reads", () => withDistRoot(({ root, reads, fileSystem }) => {
  for (const supplied of [root + "/../package", root + "/.", root + "/", root.replace("/package", "//package"), relative("/", root)]) {
    assert.throws(() => distChecks.readDistInventory(supplied, fileSystem));
    assert.equal(reads.length, 0, supplied);
  }
}));

for (const spelling of ["Owned", "owned"]) test(`dist root case-insensitive model ${spelling === "Owned" ? "admits canonical spelling" : "refuses alias before payload reads"}`, () => {
  const reads = [];
  const fileSystem = {
    readdirSync(directory) {
      const names = new Map([["/", ["case-model"]], ["/case-model", ["Owned"]], ["/case-model/owned", ["dist"]], ["/case-model/owned/dist", ["index.js"]]]);
      assert.ok(names.has(directory.toLowerCase()), directory);
      return names.get(directory.toLowerCase());
    },
    lstatSync(filename) { return { isDirectory: () => !filename.endsWith(".js"), isFile: () => filename.endsWith(".js"), size: 1 }; },
    readFileSync(filename) { reads.push(filename); return Buffer.from("x"); },
  };
  if (spelling === "Owned") {
    assert.deepEqual(distChecks.readDistInventory(`/case-model/${spelling}`, fileSystem), [{ path: "dist/index.js", sha256: digest("x") }]);
    assert.equal(reads.length, 1);
  } else {
    assert.throws(() => distChecks.readDistInventory(`/case-model/${spelling}`, fileSystem), /dist root/);
    assert.equal(reads.length, 0);
  }
});

test("maintained outer launcher rejects inherited startup settings before the verifier starts", () => {
  const directory = mkdtempSync(join(tmpdir(), "safe-bash-outer-launch-control-"));
  try {
    const environment = cleanEnvironment(directory);
    const launcher = readRegularInput(authority, "tests/integration/s3-http-exports/exports.test.ts", 100000);
    writeFileSync(join(directory, "exports.test.mjs"), launcher);
    assert.deepEqual(readFileSync(join(directory, "exports.test.mjs")), launcher);
    writeFileSync(join(directory, "archive-controls.test.mjs"), "export {};\n");
    writeFileSync(join(directory, "archive-parser.test.mjs"), "export {};\n");
    writeFileSync(join(directory, "committed-archive.mjs"), `export { cleanEnvironment } from ${JSON.stringify(new URL("../packages/safe-bash/tests/integration/s3-http-exports/committed-archive.mjs", import.meta.url).href)};\n`);
    const startupMarker = join(directory, "startup-ran");
    const verifierMarker = join(directory, "synthetic-verifier-ran");
    const startup = join(directory, "startup.cjs");
    writeFileSync(startup, `require("node:fs").writeFileSync(${JSON.stringify(startupMarker)}, "owned startup control"); process.exit(86);\n`);
    writeFileSync(join(directory, "verify.mjs"), `import {writeFileSync} from "node:fs"; writeFileSync(${JSON.stringify(verifierMarker)},JSON.stringify({revision:process.argv[2],environment:process.env})); writeFileSync(process.argv[3],JSON.stringify({status:"pass",steps:[]})); process.exitCode=0;\n`);
    const observedEnvironments = [];
    for (const mode of ["baseline", "poison"]) {
      if (existsSync(verifierMarker)) rmSync(verifierMarker);
      const poison = mode === "baseline" ? {} : {
        NODE_OPTIONS: `--require=${startup}`, NODE_PATH: directory, BASH_ENV: startup, ENV: startup,
        SHELLOPTS: "xtrace:functrace", BASHOPTS: "extdebug", "BASH_FUNC_untrusted%%": "() { exit 99; }",
        PATH: "/untrusted-outer-path", HOME: "/untrusted-outer-home", LC_ALL: "untrusted-locale", TZ: "untrusted-timezone",
        GIT_DIR: join(directory, "untrusted-git"), npm_config_node_options: `--require=${startup}`,
      };
      const args = ["--input-type=module", "-e", "Object.assign(process.env,JSON.parse(process.argv[1])); process.env.S3_HTTP_EXPORTS_REVISION='synthetic-launcher-only-no-commit'; await import(process.argv[2]);", JSON.stringify(poison), join(directory, "exports.test.mjs")];
      const result = spawnSync(process.execPath, args, { cwd: directory, env: environment, encoding: "utf8", timeout: 15000, maxBuffer: 1048576, detached: true });
      if (result.pid) {
        try { process.kill(-result.pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") throw error; }
      }
      console.log(JSON.stringify({ mode, launcherSha256: digest(launcher), status: result.status, startupRan: existsSync(startupMarker), verifierRan: existsSync(verifierMarker) }));
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr || result.stdout);
      assert.equal(existsSync(startupMarker), false, "outer child must not execute inherited Node preload");
      const observed = JSON.parse(readFileSync(verifierMarker, "utf8"));
      observedEnvironments.push(observed.environment);
      assert.equal(observed.revision, "synthetic-launcher-only-no-commit");
      for (const name of ["NODE_OPTIONS", "NODE_PATH", "BASH_ENV", "ENV", "SHELLOPTS", "BASHOPTS", "BASH_FUNC_untrusted%%", "GIT_DIR", "npm_config_node_options"]) assert.equal(observed.environment[name], undefined, name);
      assert.equal(observed.environment.PATH, `${dirname(process.execPath)}:/usr/bin:/bin`);
      assert.equal(observed.environment.LC_ALL, "C");
      assert.equal(observed.environment.TZ, "UTC");
    }
    for (const observed of observedEnvironments) {
      assert.ok(observed.HOME.startsWith(`${directory}/tmp/safe-bash-export-report-`));
      assert.ok(observed.TMPDIR.startsWith(`${directory}/tmp/safe-bash-export-report-`));
    }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

async function withRepository(change, run, { localTypes = false } = {}) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "safe-bash-archive-control-")));
  const repository = join(directory, "repository");
  const paths = [];
  const put = (path, bytes) => {
    mkdirSync(dirname(join(repository, path)), { recursive: true });
    writeFileSync(join(repository, path), bytes);
    if (!paths.includes(path)) paths.push(path);
  };
  for (const name of ["repository", "home", "tmp", "template", "output"]) mkdirSync(join(directory, name));
  const environment = {
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: join(directory, "home"), TMPDIR: join(directory, "tmp"),
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "Synthetic archive control", GIT_AUTHOR_EMAIL: "archive@example.invalid",
    GIT_COMMITTER_NAME: "Synthetic archive control", GIT_COMMITTER_EMAIL: "archive@example.invalid",
    LC_ALL: "C", LANG: "C", TZ: "UTC",
  };
  const git = (args, { input, raw = false } = {}) => {
    const result = spawnSync(fixtureGit, ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-c", "core.ignorecase=false", ...args], {
      cwd: repository, env: environment, input, encoding: raw ? undefined : "utf8", timeout: 10000, maxBuffer: 1048576,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    return raw ? result.stdout : result.stdout.trim();
  };
  try {
    const manifest = archiveManifestFixture();
    manifest.dependencies = { "@noble/ciphers": "2.4.0", "@noble/hashes": "2.4.0" };
    manifest.exports = Object.fromEntries(Object.entries(manifest.exports).filter(([path]) => [".", "./fs/s3", "./fs/s3/http"].includes(path)));
    // This synthetic S3 fixture has no Playwright sources or public peer entries.
    delete manifest.devDependencies["@poe-code/safe-playwright"];
    // This synthetic S3 fixture has no SafeJS sources or public peer entry.
    delete manifest.devDependencies["@poe-code/safe-js"];
    // Its filesystem declarations come from the synthetic public peer below.
    delete manifest.devDependencies["@poe-code/safe-fs"];
    // This synthetic S3 fixture has no media sources or declaration dependency.
    delete manifest.devDependencies["safe-bash-media-engine"];
    delete manifest.devDependencies["@poe-code/remote-execution"];
    // This synthetic S3 fixture has no Pandoc sources or declaration dependency.
    delete manifest.devDependencies["safe-bash-command-pandoc"];
    // This synthetic S3 fixture has no CSV sources or public peer entry.
    delete manifest.devDependencies["safe-bash-command-csvkit"];
    // This synthetic S3 fixture has no spreadsheet sources or public peer entry.
    delete manifest.devDependencies["@poe-code/ssconvert"];
    // This synthetic S3 fixture has no PDF SDK sources or declaration dependency.
    delete manifest.devDependencies["safe-bash-pdf-engine"];
    // Its synthetic S3 sources do not import private command contracts or implementations.
    for (const name of Object.keys(manifest.poeCode?.integration?.privateWorkspaces ?? {})) {
      delete manifest.devDependencies[name];
    }
    delete manifest.poeCode.integration.privateWorkspaces;
    // The synthetic OP sources below remain an explicit build prerequisite.
    manifest.devDependencies["safe-bash-command-op"] = "*";
    const root = { name: "poe-code", version: "0.0.0-synthetic", type: "module", private: true, workspaces: ["packages/*"], devDependencies: { "@poe-platform/safe-bash": "*", "poe-code": "file:." }, exports: Object.fromEntries(Object.entries(manifest.exports).map(([path, conditions]) => [path === "." ? "./safe-bash" : `./safe-bash${path.slice(1)}`, distChecks.mirrorArchiveExportTargets(conditions)])) };
    root.exports["./safe-fs"] = { types: "./packages/safe-fs/dist/index.d.ts", import: "./dist/shared/safe-js/safe-fs.js" };
    const marker = join(directory, "unexpected-lifecycle");
    root.scripts = Object.fromEntries(["prepare", "prepack", "postpack", "preinstall", "postinstall"].map(name => [name, `node -e ${JSON.stringify(`require("node:fs").writeFileSync(${JSON.stringify(marker)}, ${JSON.stringify(name)})`)}`]));
    const lock = { name: root.name, version: root.version, lockfileVersion: 3, packages: {
      "": { name: root.name, version: root.version, workspaces: root.workspaces, devDependencies: root.devDependencies },
      [packagePrefix]: { name: manifest.name, version: manifest.version, dependencies: structuredClone(manifest.dependencies), devDependencies: manifest.devDependencies, peerDependencies: structuredClone(manifest.peerDependencies), peerDependenciesMeta: structuredClone(manifest.peerDependenciesMeta), engines: manifest.engines },
      "node_modules/@poe-platform/safe-bash": { resolved: packagePrefix, link: true },
      "node_modules/poe-code": { resolved: "", link: true },
    } };
    const op = { name: "safe-bash-command-op", private: true, type: "module", exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } } };
    put("packages/safe-bash-command-op/package.json", JSON.stringify(op));
    put("packages/safe-bash-command-op/tsconfig.json", readRegularInput(resolve(authority, "../safe-bash-command-op"), "tsconfig.json", 300000));
    put("packages/safe-bash-command-op/src/index.ts", "export interface SyntheticOpBackend { name: string }\n");
    lock.packages["packages/safe-bash-command-op"] = { name: op.name };
    lock.packages["node_modules/safe-bash-command-op"] = { resolved: "packages/safe-bash-command-op", link: true };
    const sourceLock = JSON.parse(readRegularInput(resolve(authority, "../.."), "package-lock.json", 16 * 1024 * 1024));
    for (const name of ["@noble/ciphers", "@noble/hashes", "pako"]) lock.packages[`node_modules/${name}`] = structuredClone(sourceLock.packages[`node_modules/${name}`]);
    for (const identity of Object.values(resolveTools().identities)) lock.packages[relative(resolve(authority, "../.."), identity.root)] = { version: identity.version };
    for (const path of ["tsconfig.json", "tsconfig.build.json", "integration-boundaries.json", "scripts/integration-inputs.mjs", "scripts/typecheck-integration-inputs.mjs", "scripts/build.mjs", "scripts/generate-native-storage-sources.mjs", ...boundaries.fixtureDirectories.map(fixture => fixture.owner)]) {
      put(`${packagePrefix}/${path}`, readRegularInput(authority, path, 300000, undefined, boundaries));
    }
    put("scripts/guard-package-dist.mjs", readRegularInput(join(authority, "../.."), "scripts/guard-package-dist.mjs", 300000));
    put(`${packagePrefix}/README.md`, "Synthetic committed archive control, not a product qualification.\n");
    for (const path of boundaries.heldSourceFiles) put(`${packagePrefix}/${path}`, "SYNTHETIC_WITHHELD_SENTINEL\n");
    for (const path of boundaries.heldEvidenceDirectories) put(`${packagePrefix}/${path}/synthetic-held.ts`, "SYNTHETIC_WITHHELD_EVIDENCE_SENTINEL\n");
    put(`${packagePrefix}/src/index.ts`, 'export * from "./fs/s3/http/index.js";\nexport { FsError, MemoryFileSystem } from "poe-code/safe-fs";\nexport type { S3Transport } from "./fs/s3/index.js";\nimport { sha256 } from "@noble/hashes/sha2.js";\nexport { ecb } from "@noble/ciphers/aes.js";\nexport const dependencyControl = sha256(new Uint8Array()).length;\n');
    put(`${packagePrefix}/src/core.ts`, 'export * from "./index.js";\n');
    put(`${packagePrefix}/src/core.browser.ts`, 'export * from "./core.js";\n');
    const transport = 'export interface S3Transport { headObject(): void; getObject(): void; putObject(): void; copyObject(): void; deleteObject(): void; listObjectsV2(): void }\n';
    put(`${packagePrefix}/src/fs/s3/index.ts`, transport);
    const types = `import type { ClientRequest, IncomingMessage, RequestOptions } from "node:http";
export interface S3HttpCredentials { accessKeyId: string; secretAccessKey: string; sessionToken?: string }
export type S3HttpCredentialProvider = (options: { readonly signal: AbortSignal }) => Promise<S3HttpCredentials>;
export type S3HttpRequestFactory = (options: RequestOptions, response: (message: IncomingMessage) => void) => ClientRequest;
export interface S3HttpTransportOptions { endpoint: string; region: string; credentials: S3HttpCredentials | S3HttpCredentialProvider; addressingStyle?: "path"; listUrlEncoding?: "percent"; clock?: () => Date; request?: S3HttpRequestFactory; allowInsecureHttp?: boolean; maxPutBytes?: number; maxGetBytes?: number; maxXmlBytes?: number; requestTimeoutMs?: number; enableCopy?: boolean; verifiedConditionalOperations?: { put: boolean; copy: boolean; delete: boolean } }
`;
    if (localTypes) put(`${packagePrefix}/src/fs/s3/http/types.ts`, types);
    put(`${packagePrefix}/src/fs/s3/http/index.ts`, localTypes
      ? 'export { createS3HttpTransport } from "poe-code/safe-fs";\nexport type * from "./types.js";\n'
      : 'export { createS3HttpTransport } from "poe-code/safe-fs";\nexport type { S3HttpCredentials, S3HttpCredentialProvider, S3HttpRequestFactory, S3HttpTransportOptions } from "poe-code/safe-fs";\n');
    const peerFiles = new Map([
      ["packages/safe-fs/dist/index.d.ts", types + transport + "export declare function createS3HttpTransport(options: S3HttpTransportOptions): S3Transport;\nexport declare class FsError extends Error {}\nexport declare class MemoryFileSystem {}\n"],
      ["dist/shared/safe-js/safe-fs.js", 'export { createS3HttpTransport, FsError, MemoryFileSystem } from "./shared.js";\n'],
      ["dist/shared/safe-js/shared.js", "export class FsError extends Error {}\nexport class MemoryFileSystem {}\nexport function createS3HttpTransport(options) { void options; return { headObject() {}, getObject() {}, putObject() {}, copyObject() {}, deleteObject() {}, listObjectsV2() {} }; }\n"],
    ]);
    const fixture = { directory, repository, output: join(directory, "output"), manifest, root, lock, marker, put, paths, git, indexEntries: [], peerFiles, peerArtifact: join(directory, "peer.tgz") };
    change(fixture);
    put("package.json", JSON.stringify(root));
    put("package-lock.json", JSON.stringify(lock));
    put(`${packagePrefix}/package.json`, JSON.stringify(manifest));
    const peerStaging = join(directory, "peer-staging");
    for (const [path, bytes] of new Map([["package.json", JSON.stringify(root)], ...peerFiles])) {
      mkdirSync(dirname(join(peerStaging, "package", path)), { recursive: true });
      writeFileSync(join(peerStaging, "package", path), bytes, { flag: "wx" });
      if (path !== "package.json") {
        mkdirSync(dirname(join(repository, path)), { recursive: true });
        writeFileSync(join(repository, path), bytes, { flag: "wx" });
      }
    }
    resolveTools().tar.c({ cwd: peerStaging, file: fixture.peerArtifact, gzip: true, sync: true, portable: true, noPax: true }, ["package/package.json", ...[...peerFiles.keys()].map(path => `package/${path}`)]);
    git(["init", "--quiet", `--template=${join(directory, "template")}`]);
    const committed = fixture.stagedOnly ? paths.filter(path => !path.startsWith(`${packagePrefix}/`)) : paths;
    git(["add", "--", ...committed]);
    for (const entry of fixture.indexEntries) {
      const oid = git(["hash-object", "-w", "--stdin"], { input: entry.bytes });
      git(["update-index", "--add", "--cacheinfo", `100644,${oid},${entry.path}`]);
    }
    git(["commit", "--quiet", "-m", "test: synthetic committed archive fixture"]);
    if (fixture.stagedOnly) git(["add", "--", ...paths.filter(path => path.startsWith(`${packagePrefix}/`))]);
    await run(fixture);
  } finally { rmSync(directory, { recursive: true, force: true }); }
}

function requestedBodies(args, options) {
  const position = args.indexOf("cat-file");
  if (position < 0) return [];
  const mode = args[position + 1];
  if (mode === "-s" || mode.startsWith("--batch-check")) return [];
  if (mode === "blob") return [args[position + 2]];
  assert.equal(mode, "--batch", "unmonitored Git body request mode");
  const ids = options.input.toString().split("\n");
  assert.equal(ids.pop(), "");
  for (const oid of ids) assert.match(oid, /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u);
  return ids;
}

for (const key of ["", packagePrefix]) test(`committed workspace rejects peer metadata lock drift: ${key || "root"}`, async () => {
  await withRepository(fixture => {
    fixture.lock.packages[key].peerDependenciesMeta = { unbound: { optional: true } };
  }, fixture => {
    assert.throws(() => inspectCommittedCandidate(fixture.repository, "HEAD", fixture.output), /workspace lock drift: .* peerDependenciesMeta/);
  });
});

for (const defect of ["guard", "manifest"]) test(`committed bootstrap rejects bad ${defect} before requesting product source bodies`, async () => {
  for (const mutation of defect === "guard" ? ["same-length", "short"] : ["short", "missing-exclusion", "missing-comments-exclusion", "reordered-comments-exclusion", ...["js", "js.map", "d.ts", "d.ts.map"].flatMap(suffix => [`missing-formats-${suffix}`, `missing-op-test-${suffix}`]), "reordered-formats-exclusion", "reordered-op-test-exclusion", "widened-exclusion", "traversal-exclusion", "postbuild"]) await withRepository(fixture => {
    if (defect === "guard") {
      const bytes = mutation === "short" ? Buffer.from("throw new Error('untrusted guard');\n") : readRegularInput(resolve(authority, "../.."), "scripts/guard-package-dist.mjs", 300000);
      if (mutation === "same-length") bytes[Math.floor(bytes.length / 2)] ^= 1;
      fixture.put("scripts/guard-package-dist.mjs", bytes);
    } else if (mutation === "postbuild") fixture.manifest.scripts.postbuild = "node untrusted-postbuild.mjs";
    else if (mutation === "short") fixture.manifest.files = ["src"];
    else if (mutation === "missing-exclusion") fixture.manifest.files.pop();
    else if (mutation === "missing-comments-exclusion") fixture.manifest.files.splice(fixture.manifest.files.indexOf("!dist/commands/yq/comments.d.ts.map"), 1);
    else if (mutation.startsWith("missing-formats-")) fixture.manifest.files.splice(fixture.manifest.files.indexOf(`!dist/commands/yq/formats.${mutation.slice("missing-formats-".length)}`), 1);
    else if (mutation.startsWith("missing-op-test-")) fixture.manifest.files.splice(fixture.manifest.files.indexOf(`!dist/commands/op/op.test.${mutation.slice("missing-op-test-".length)}`), 1);
    else if (mutation === "reordered-formats-exclusion") {
      const index = fixture.manifest.files.indexOf("!dist/commands/yq/formats.js");
      [fixture.manifest.files[index], fixture.manifest.files[index + 1]] = [fixture.manifest.files[index + 1], fixture.manifest.files[index]];
    }
    else if (mutation === "reordered-comments-exclusion") {
      const index = fixture.manifest.files.indexOf("!dist/commands/yq/comments.js");
      [fixture.manifest.files[index], fixture.manifest.files[index + 1]] = [fixture.manifest.files[index + 1], fixture.manifest.files[index]];
    }
    else if (mutation === "reordered-op-test-exclusion") {
      const index = fixture.manifest.files.indexOf("!dist/commands/op/op.test.js");
      [fixture.manifest.files[index], fixture.manifest.files[index + 1]] = [fixture.manifest.files[index + 1], fixture.manifest.files[index]];
    }
    else fixture.manifest.files.push(mutation === "widened-exclusion" ? "!dist/commands/yq" : "!dist/../src");
  }, fixture => {
    const sourceOids = new Set(fixture.git(["ls-tree", "-r", "--format=%(objectname)", "HEAD", "--", `${packagePrefix}/src`]).split("\n"));
    const reads = [];
    const execute = (command, args, options) => {
      reads.push(...requestedBodies(args, options));
      return spawnSync(command, args, options);
    };
    assert.throws(() => inspectCommittedCandidate(fixture.repository, "HEAD", fixture.output, execute), error => {
      assert.match(error.message, defect === "guard" ? /committed guard differs/ : mutation === "postbuild" ? /unapproved package lifecycle: postbuild/ : /dist/);
      if (defect === "guard") {
        assert.ok(error instanceof assert.AssertionError);
        assert.equal(error.code, "ERR_ASSERTION");
        assert.equal(error.message, "committed guard differs from reviewed verifier authority");
      }
      return true;
    });
    assert.ok(reads.length > 0, "bootstrap refusal must authenticate committed inputs");
    assert.deepEqual(reads.filter(oid => sourceOids.has(oid)), [], "untrusted bootstrap must not request product source bodies");
    assert.equal(existsSync(fixture.marker), false);
  });
});

test("committed admission batches exact object IDs while retaining raw admitted path and payload bytes", async () => {
  const path = `${packagePrefix}/src/tab\tλ.ts`;
  const payload = Buffer.from([0, 10, 255, 13]);
  await withRepository(fixture => fixture.put(path, payload), fixture => {
    const calls = [];
    const execute = (command, args, options) => {
      if (args.includes("cat-file")) calls.push({ args, options });
      return spawnSync(command, args, options);
    };
    const candidate = inspectCommittedCandidate(fixture.repository, "HEAD", fixture.output, execute);
    assert.deepEqual(candidate.files.get(path), payload);
    for (const input of ["scripts/guard-package-dist.mjs", ...["tsconfig.json", "tsconfig.build.json", "integration-boundaries.json", "scripts/integration-inputs.mjs", "scripts/typecheck-integration-inputs.mjs", "scripts/build.mjs", "scripts/generate-native-storage-sources.mjs"].map(input => `${packagePrefix}/${input}`)]) {
      const expected = readRegularInput(resolve(authority, "../.."), input, 300000);
      const actual = candidate.files.get(input);
      assert.ok(Buffer.isBuffer(actual) && Buffer.isBuffer(expected), input);
      assert.notEqual(actual, expected, input);
      assert.ok(actual.equals(expected), input);
    }
    assert.ok(candidate.blobReads.includes(path));
    assert.ok(calls[0].args.some(arg => arg.startsWith("--batch-check")));
    assert.equal(calls.filter(call => call.args.some(arg => arg.startsWith("--batch-check"))).length, 1);
    const bodies = calls.slice(1).flatMap(call => requestedBodies(call.args, call.options));
    assert.equal(bodies.length, candidate.files.size);
    for (const call of calls) {
      assert.ok(call.args.includes("--no-replace-objects"));
      assert.equal(call.options.input.toString().includes(path), false);
      assert.equal(call.args.includes("-s") || call.args.includes("blob"), false);
    }
    console.log(JSON.stringify({ files: candidate.files.size, catFileProcesses: calls.length, rawPath: path }));
  });
});

test("committed archive rejects a missing package prefix even when integration files are staged", async () => {
  await withRepository(fixture => { fixture.stagedOnly = true; }, fixture => {
    assert.throws(() => inspectCommittedCandidate(fixture.repository, "HEAD", fixture.output), /integrated package prefix/);
  });
});

test("committed archive requires the committed output guard and matching workspace lock", async () => {
  for (const defect of ["guard", "lock"]) await withRepository(fixture => {
    if (defect === "guard") {
      rmSync(join(fixture.repository, "scripts/guard-package-dist.mjs"));
      fixture.paths.splice(fixture.paths.indexOf("scripts/guard-package-dist.mjs"), 1);
    } else fixture.lock.packages[packagePrefix].devDependencies = { ...fixture.manifest.devDependencies, typescript: "0.0.0" };
  }, fixture => {
    assert.throws(() => inspectCommittedCandidate(fixture.repository, "HEAD", fixture.output), defect === "guard" ? /committed.*guard/ : /workspace lock/);
  });
});

for (const script of ["build.mjs"]) for (const defect of ["missing", "drift", "symlink", "legacy-command"]) test(`committed guarded ${script} rejects ${defect} before execution`, async () => {
  const entrypoint = `${packagePrefix}/scripts/${script}`;
  for (const mutation of defect === "drift" ? ["same-length", "short"] : ["short"]) await withRepository(fixture => {
    if (defect === "missing") {
      rmSync(join(fixture.repository, entrypoint));
      fixture.paths.splice(fixture.paths.indexOf(entrypoint), 1);
    } else if (defect === "drift") {
      const bytes = mutation === "short" ? Buffer.from("throw new Error('unreviewed compiler must not execute');\n") : readRegularInput(authority, `scripts/${script}`, 300000);
      if (mutation === "same-length") bytes[Math.floor(bytes.length / 2)] ^= 1;
      fixture.put(entrypoint, bytes);
    } else if (defect === "symlink") {
      rmSync(join(fixture.repository, entrypoint));
      symlinkSync("integration-inputs.mjs", join(fixture.repository, entrypoint));
    } else fixture.manifest.scripts.build = "node ../../scripts/guard-package-dist.mjs && node scripts/integration-inputs.mjs && tsc -p tsconfig.build.json";
  }, fixture => {
    const tree = fixture.git(["ls-tree", "-rz", "--full-tree", "HEAD"], { raw: true });
    assert.equal(tree.at(-1), 0);
    const entry = tree.subarray(0, -1).toString("utf8").split("\0").find(record => record.slice(record.indexOf("\t") + 1) === entrypoint);
    const forbidden = defect === "symlink" ? entry?.slice(0, entry.indexOf("\t")).split(" ")[2] : undefined;
    if (defect === "missing") assert.equal(entry, undefined);
    else assert.ok(entry);
    if (defect === "symlink") { assert.ok(entry.startsWith("120000 blob ")); assert.ok(forbidden); }
    let admittedBlobReads = 0;
    const sourceOids = new Set(fixture.git(["ls-tree", "-r", "--format=%(objectname)", "HEAD", "--", `${packagePrefix}/src`]).split("\n"));
    const execute = (command, args, options) => {
      for (const oid of requestedBodies(args, options)) {
        admittedBlobReads += 1;
        assert.notEqual(oid, forbidden, "nonregular compiler body must not be read");
        assert.ok(!sourceOids.has(oid), "untrusted bootstrap must not request product source bodies");
      }
      return spawnSync(command, args, options);
    };
    const expected = defect === "missing" ? `missing committed input: ${entrypoint}`
      : defect === "drift" ? `committed build input differs from reviewed authority: scripts/${script}`
        : defect === "symlink" ? `not a regular committed input: ${entrypoint}`
          : "unreviewed committed build command";
    assert.throws(() => inspectCommittedCandidate(fixture.repository, "HEAD", fixture.output, execute), error => {
      assert.equal(defect === "legacy-command" ? error.message.split("\n")[0] : error.message, expected);
      if (defect === "drift") {
        assert.ok(error instanceof assert.AssertionError);
        assert.equal(error.code, "ERR_ASSERTION");
        assert.equal(error.message, `committed build input differs from reviewed authority: scripts/${script}`);
      }
      return true;
    });
    if (defect === "missing" || defect === "symlink") assert.equal(admittedBlobReads, 0);
    else assert.ok(admittedBlobReads > 0);
    assert.equal(existsSync(fixture.marker), false);
    console.log(JSON.stringify({ defect, admittedBlobReads, forbiddenCompilerBodyReads: 0, candidateExecution: false }));
  });
});

test("committed build script drift and held path aliases fail before candidate execution", async () => {
  for (const defect of ["script", "held-alias", "source-case-alias"]) await withRepository(fixture => {
    if (defect === "script") fixture.put(`${packagePrefix}/scripts/integration-inputs.mjs`, "throw new Error('must not execute');\n");
    else if (defect === "held-alias") fixture.indexEntries.push({ path: `${packagePrefix}/src/commands/XAN/design-evidence/extra.ts`, bytes: "SYNTHETIC_WITHHELD_SENTINEL\n" });
    else fixture.indexEntries.push({ path: `${packagePrefix}/src/INDEX.ts`, bytes: "SYNTHETIC_CASE_ALIAS_SENTINEL\n" });
  }, fixture => {
    if (defect === "held-alias") {
      const tree = fixture.git(["ls-tree", "-rz", "--full-tree", "HEAD"], { raw: true });
      assert.equal(tree.at(-1), 0);
      const records = tree.subarray(0, -1).toString("utf8").split("\0");
      const alias = records.find(record => record.slice(record.indexOf("\t") + 1) === `${packagePrefix}/src/commands/XAN/design-evidence/extra.ts`);
      assert.ok(alias, "synthetic committed tree must contain the exact case-alias bytes");
      console.log(JSON.stringify({ defect, treeBytes: tree.length, alias }));
    }
    assert.throws(() => inspectCommittedCandidate(fixture.repository, "HEAD", fixture.output), error => {
      assert.match(error.message, defect === "script" ? /differs from reviewed authority/ : /case alias/, defect);
      if (defect === "script") {
        assert.ok(error instanceof assert.AssertionError);
        assert.equal(error.code, "ERR_ASSERTION");
        assert.equal(error.message, "committed build input differs from reviewed authority: scripts/integration-inputs.mjs");
      }
      return true;
    });
  });
});

test("committed archive refuses source symlinks and package prepare lifecycles before build or pack", async () => {
  for (const defect of ["symlink", "prepare"]) await withRepository(fixture => {
    if (defect === "prepare") fixture.manifest.scripts.prepare = "node -e \"throw new Error('must not execute')\"";
    else {
      const path = join(fixture.repository, packagePrefix, "src/index.ts");
      rmSync(path);
      symlinkSync("commands/xan/argv.ts", path);
    }
  }, fixture => {
    assert.throws(() => inspectCommittedCandidate(fixture.repository, "HEAD", fixture.output), defect === "prepare" ? /lifecycle/ : /regular committed/);
    assert.equal(existsSync(fixture.marker), false);
  });
});

test("pre-read committed admission never requests held blobs or nonregular input bodies", async () => {
  for (const defect of ["none", "source-symlink", "guard-symlink", "held-alias"]) await withRepository(fixture => {
    if (defect === "held-alias") fixture.indexEntries.push({ path: `${packagePrefix}/src/commands/XAN/design-evidence/extra.ts`, bytes: "SYNTHETIC_WITHHELD_SENTINEL\n" });
    if (defect.endsWith("symlink")) {
      const path = defect === "source-symlink" ? `${packagePrefix}/src/index.ts` : "scripts/guard-package-dist.mjs";
      rmSync(join(fixture.repository, path));
      symlinkSync("SYNTHETIC_NONREGULAR_INPUT_TARGET", join(fixture.repository, path));
    }
  }, fixture => {
    const tree = fixture.git(["ls-tree", "-rz", "--full-tree", "HEAD"], { raw: true });
    assert.equal(tree.at(-1), 0);
    const forbidden = new Set();
    for (const record of tree.subarray(0, -1).toString("utf8").split("\0")) {
      const separator = record.indexOf("\t");
      const [mode, , oid] = record.slice(0, separator).split(" ");
      const path = record.slice(separator + 1);
      if (mode !== "100644" || path.toLowerCase().includes("/commands/xan/") || boundaries.heldEvidenceDirectories.some(held => path.startsWith(`${packagePrefix}/${held}/`))) forbidden.add(oid);
    }
    assert.ok(forbidden.size >= 2);
    const readOids = [];
    const execute = (command, args, options) => {
      for (const oid of requestedBodies(args, options)) {
        readOids.push(oid);
        assert.ok(!forbidden.has(oid), `forbidden synthetic blob read attempted: ${oid}`);
      }
      return spawnSync(command, args, options);
    };
    if (defect === "none") {
      const candidate = inspectCommittedCandidate(fixture.repository, "HEAD", fixture.output, execute);
      assert.ok(candidate.files.has(`${packagePrefix}/src/index.ts`));
      assert.equal(candidate.withheldPaths.length, boundaries.heldSourceFiles.length + boundaries.heldEvidenceDirectories.filter(path => path.startsWith("src/")).length);
    } else assert.throws(() => inspectCommittedCandidate(fixture.repository, "HEAD", fixture.output, execute), defect === "held-alias" ? /case alias/ : /regular committed/);
    if (defect === "none") assert.ok(readOids.length > 0, "positive admitted blob-read control was not exercised");
    else assert.equal(readOids.length, 0, "structural refusal must precede every body request");
    console.log(JSON.stringify({ defect, admittedBlobReads: readOids.length, forbiddenObjectIdentities: forbidden.size, forbiddenReads: 0 }));
  });
});

test("pre-read archive refusal rejects file-kind and size before read or parser construction", async () => {
  const tar = { get Parser() { return assert.fail("unadmitted parser construction"); } };
  for (const stat of [{ isFile: () => false, size: 1 }, { isFile: () => true, size: 128 * 1024 * 1024 + 1 }]) {
    let reads = 0;
    let inspections = 0;
    const fileSystem = {
      lstatSync() { inspections += 1; return stat; },
      readFileSync() { reads += 1; assert.fail("unadmitted archive read"); },
    };
    await assert.rejects(readArchive(tar, "synthetic-refused-archive", "0".repeat(64), () => assert.fail("unadmitted archive entry"), fileSystem), /archive size or kind/);
    assert.equal(inspections, 1);
    assert.equal(reads, 0);
  }
});

for (const [profile, localTypes] of [["packed-root", false], ["checkout-root", false], ["checkout-root", true]]) test(`synthetic committed package passes consumers with ancestor Git isolation and hostile inherited startup settings${localTypes ? " retaining legacy local declarations" : profile === "checkout-root" ? " using default checkout profile" : ""}`, { timeout: 180000 }, async () => {
  await withRepository(() => {}, async fixture => {
    fixture.git(["config", "--local", "core.hooksPath", join(fixture.directory, "owned-hooks")]);
    const before = readFileSync(join(fixture.repository, ".git/config"));
    fixture.put(`${packagePrefix}/src/index.ts`, "throw new Error('uncommitted product bytes must not be built');\n");
    fixture.git(["add", "--", `${packagePrefix}/src/index.ts`]);
    const startup = join(fixture.directory, "forbidden-startup.cjs");
    writeFileSync(startup, `require("node:fs").writeFileSync(${JSON.stringify(fixture.marker)}, "inherited startup"); throw new Error("inherited startup executed");\n`);
    const poison = { BASH_ENV: startup, ENV: startup, NODE_OPTIONS: `--require=${startup}`, NODE_PATH: fixture.repository,
      SHELLOPTS: "xtrace:functrace", BASHOPTS: "extdebug", "BASH_FUNC_untrusted%%": "() { exit 99; }",
      GIT_DIR: join(fixture.directory, "nonexistent-git-dir"), GIT_WORK_TREE: join(fixture.directory, "nonexistent-work-tree"),
      GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: join(fixture.directory, "untrusted-hooks") };
    const result = spawnSync(process.execPath, ["--input-type=module", "-e",
      "Object.assign(process.env,JSON.parse(process.argv[1])); const {verifyCommittedExports}=await import(process.argv[2]); const report=await verifyCommittedExports({repository:process.cwd(),revision:'HEAD',peerArtifact:process.argv[3]}); process.stdout.write(JSON.stringify(report)); if(report.status!=='pass')process.exitCode=1;",
      JSON.stringify(poison), new URL("../packages/safe-bash/tests/integration/s3-http-exports/verify.mjs", import.meta.url).href, ...(profile === "packed-root" ? [fixture.peerArtifact] : [])], {
      cwd: fixture.repository, encoding: "utf8", timeout: 90000, maxBuffer: 16 * 1024 * 1024,
      env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: join(fixture.directory, "home"), TMPDIR: fixture.repository, LC_ALL: "C", LANG: "C", TZ: "UTC", TERM: "xterm-256color" },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const report = JSON.parse(result.stdout);
    assert.equal(report.status, "pass", JSON.stringify(report));
    assert.equal(report.qualification, "synthetic-committed-fixture-not-release-qualification");
    assert.ok(report.tools.copied.semver.some(file => file.path === "package.json"
      && file.sha256 === report.tools.packages.semver.manifestSha256), "compiler runtime dependency must have copied-byte authority");
    assert.deepEqual(report.package.peerDependencies, { "poe-code": ">=13.0.0", yaml: "2.9.0", "@poe-platform/tesseract": "^0.1.0" });
    assert.deepEqual(report.package.runtimeDependencies, { "@noble/ciphers": "2.4.0", "@noble/hashes": "2.4.0" });
    assert.deepEqual(report.dependencies.map(binding => binding.name), ["@noble/ciphers", "@noble/hashes"]);
    assert.ok(report.steps.find(step => step.label === "offline tarball install without lifecycles").args.includes(report.dependencies[0].tarball));
    assert.equal(report.peerRuntimeBinding.edges["node_modules/@poe-platform/safe-bash/dist/index.js"]["@noble/hashes/sha2.js"], "node_modules/@noble/hashes/sha2.js");
    assert.equal(report.peerRuntimeBinding.edges["node_modules/@poe-platform/safe-bash/dist/index.js"].pako, undefined);
    assert.equal(report.peer.profile, profile);
    assert.equal(report.peer.version, fixture.root.version);
    assert.equal(report.peer.integrity, null);
    assert.equal(report.peer.tarballSha256, profile === "packed-root" ? digest(readFileSync(fixture.peerArtifact)) : null);
    assert.equal(report.peer.entries["poe-code/safe-fs"], "dist/shared/safe-js/safe-fs.js");
    assert.equal(report.archivePaths.includes(`${packagePrefix}/src/fs/s3/http/types.ts`), localTypes);
    assert.equal(report.package.files.includes("dist/fs/s3/http/types.d.ts"), localTypes);
    assert.equal(report.typecheck.files.some(path => path.endsWith("/node_modules/@poe-platform/safe-bash/dist/fs/s3/http/types.d.ts")), localTypes);
    assert.equal(report.runtime.requests, 0);
    assert.equal(report.typecheck.sourceFallback, false);
    assert.deepEqual(report.typecheck.negativeDiagnosticCodes, [2322, 2345, 2741]);
    const build = report.steps.find(step => step.label === "isolated committed compiler build");
    assert.ok(build);
    assert.deepEqual(build.args, ["scripts/build.mjs"]);
    assert.ok(report.blobReads.includes(`${packagePrefix}/scripts/build.mjs`));
    assert.ok(report.blobReads.includes("packages/safe-bash-command-op/src/index.ts"));
    assert.ok(report.archivePaths.includes("packages/safe-bash-command-op/tsconfig.json"));
    assert.ok(report.steps.find(step => step.label === "isolated committed op compiler build"));
    assert.ok(report.op.emitted.some(entry => entry.path === "packages/safe-bash-command-op/dist/index.d.ts"));
    assert.ok(report.archivePaths.includes(`${packagePrefix}/scripts/build.mjs`));
    assert.ok(report.blobReads.includes(`${packagePrefix}/scripts/generate-native-storage-sources.mjs`));
    assert.ok(report.archivePaths.includes(`${packagePrefix}/scripts/generate-native-storage-sources.mjs`));
    assert.ok(report.build.execution.includes("private workspace assets come from authenticated build prerequisites"));
    assert.equal(report.distBaseline.sourceCommit, report.sourceCommit);
    assert.equal(report.distBaseline.archiveSha256, report.archive.sha256);
    assert.deepEqual(report.distBaseline.files.map(entry => entry.path), report.package.files.filter(path => path.startsWith("dist/")));
    assert.deepEqual(report.distChecks, ["copied", "packed", "copied after pack", "before runtime", "before strict types", "before invalid types", "final built", "final copied", "final installed"]);
    assert.equal(report.withheldPaths.length, boundaries.heldSourceFiles.length + boundaries.heldEvidenceDirectories.filter(path => path.startsWith("src/")).length);
    assert.ok(report.blobReads.every(path => !path.includes("/src/commands/xan/")));
    assert.ok(report.archivePaths.every(path => !path.includes("/src/commands/xan/")));
    assert.ok(report.steps.every(step => !step.args.includes("prepare") && !step.args.includes("build")));
    assert.ok(report.steps.every(step => step.cwd.startsWith(`${fixture.repository}/safe-bash-http-exports-`)), "the pack/build/install isolation control must run below the synthetic Git ancestor");
    assert.equal(existsSync(fixture.marker), false);
    assert.deepEqual(readFileSync(join(fixture.repository, ".git/config")), before);
  }, { localTypes });
});

for (const defect of ["config", "source-symlink", "source-case-alias", "workspace-link"]) test(`committed op prerequisite rejects ${defect} before build`, async () => {
  await withRepository(fixture => {
    if (defect === "config") fixture.put("packages/safe-bash-command-op/tsconfig.json", '{"extends":"../../outside.json"}');
    if (defect === "source-case-alias") fixture.indexEntries.push({ path: "packages/safe-bash-command-op/src/Index.ts", bytes: "export {};\n" });
    if (defect === "workspace-link") fixture.lock.packages["node_modules/safe-bash-command-op"].resolved = "packages/other";
    if (defect === "source-symlink") {
      rmSync(join(fixture.repository, "packages/safe-bash-command-op/src/index.ts"));
      symlinkSync("../../other.ts", join(fixture.repository, "packages/safe-bash-command-op/src/index.ts"));
    }
  }, fixture => {
    assert.throws(() => inspectCommittedCandidate(fixture.repository, "HEAD", fixture.output), defect === "config" ? /op compiler config/ : defect === "workspace-link" ? /op workspace link/ : defect === "source-case-alias" ? /case alias of committed op source/ : /not a regular committed input/);
    assert.equal(existsSync(fixture.marker), false);
  });
});

test("committed private op source is built and bundled into the packed runtime", { timeout: 180000 }, async () => {
  await withRepository(fixture => {
    fixture.put("packages/safe-bash-command-op/src/index.ts", 'import { createTextEncoder } from "@kayahr/text-encoding/no-encodings"; export const opMarker = createTextEncoder("utf-8").encode("captured");\n');
    fixture.put(`${packagePrefix}/src/commands/op/index.ts`, 'export { opMarker } from "safe-bash-command-op";\n');
    const index = `${packagePrefix}/src/index.ts`;
    fixture.put(index, readFileSync(join(fixture.repository, index), "utf8") + 'export { opMarker } from "./commands/op/index.js";\n');
    const sourceLock = JSON.parse(readRegularInput(resolve(authority, "../.."), "package-lock.json", 16 * 1024 * 1024));
    const op = JSON.parse(readFileSync(join(fixture.repository, "packages/safe-bash-command-op/package.json"), "utf8"));
    op.dependencies = { "@kayahr/text-encoding": "^2.2.0" };
    fixture.put("packages/safe-bash-command-op/package.json", JSON.stringify(op));
    fixture.lock.packages["packages/safe-bash-command-op"].dependencies = structuredClone(op.dependencies);
    for (const name of [...Object.keys(op.dependencies), "esbuild", `@esbuild/${process.platform}-${process.arch}`]) fixture.lock.packages[`node_modules/${name}`] = structuredClone(sourceLock.packages[`node_modules/${name}`]);
  }, async fixture => {
    const report = await verifyCommittedExports({ repository: fixture.repository });
    assert.equal(report.status, "pass", JSON.stringify(report.error));
    assert.ok(report.steps.some(step => step.label === "isolated committed op runtime bundle"));
    assert.ok(Object.keys(report.op.bundleInputs).some(path => path.endsWith("op/src/index.ts")));
    assert.ok(Object.keys(report.op.tools).some(path => path.startsWith("node_modules/@kayahr/text-encoding/")));
    assert.ok(report.package.files.includes("dist/commands/op/index.js"));
    assert.ok(report.package.files.includes("dist/internal/op/index.d.ts"));
    assert.equal(report.runtime.requests, 0);
  });
});

test("canonical public declarations cannot drop an exported HTTP type", { timeout: 180000 }, async () => {
  await withRepository(fixture => {
    fixture.put(`${packagePrefix}/src/fs/s3/http/index.ts`, 'export { createS3HttpTransport } from "poe-code/safe-fs";\nexport type { S3HttpCredentials, S3HttpCredentialProvider, S3HttpRequestFactory } from "poe-code/safe-fs";\n');
  }, async fixture => {
    const report = await verifyCommittedExports({ repository: fixture.repository });
    assert.equal(report.status, "fail");
    assert.equal(report.runtime.factoryIdentity, true);
    assert.equal(report.runtime.requests, 0);
    assert.match(report.error.message, /strict public TypeScript consumer/);
    assert.match(report.error.message, /TS2305/);
    assert.match(report.error.message, /S3HttpTransportOptions/);
    assert.equal(report.steps.some(step => step.label === "strict invalid consumer controls"), false);
    assert.equal(existsSync(fixture.marker), false);
  });
});

for (const defect of ["missing declaration", "missing runtime", "root metadata drift", "explicit missing artifact"]) test(`default checkout peer refuses ${defect} before building or consuming`, async () => {
  await withRepository(() => {}, async fixture => {
    if (defect === "missing declaration") rmSync(join(fixture.repository, "packages/safe-fs/dist/index.d.ts"));
    if (defect === "missing runtime") rmSync(join(fixture.repository, "dist/shared/safe-js/safe-fs.js"));
    if (defect === "root metadata drift") writeFileSync(join(fixture.repository, "package.json"), JSON.stringify({ ...fixture.root, version: "0.0.0-drift" }));
    const report = await verifyCommittedExports({ repository: fixture.repository, ...(defect === "explicit missing artifact" ? { peerArtifact: join(fixture.directory, "missing-peer.tgz") } : {}) });
    assert.equal(report.status, "fail");
    assert.match(report.error.message, defect === "root metadata drift" ? /committed root/ : /ENOENT/);
    assert.deepEqual(report.steps, []);
    assert.equal(existsSync(fixture.marker), false);
  });
});

test("registry peer requires its explicit artifact instead of selecting checkout outputs", async () => {
  await withRepository(fixture => {
    delete fixture.manifest.poeCode.integration.peerProfile;
    fixture.manifest.devDependencies["poe-code"] = "13.0.0";
    fixture.lock.packages[packagePrefix].devDependencies["poe-code"] = "13.0.0";
  }, async fixture => {
    const report = await verifyCommittedExports({ repository: fixture.repository });
    assert.equal(report.status, "fail");
    assert.match(report.error.message, /requires an explicit/);
    assert.deepEqual(report.steps, []);
    assert.equal(existsSync(fixture.marker), false);
  });
});

for (const scenario of [
  { name: "copied bytes", anchor: '    copyRegularTree(join(snapshot, "dist"), join(packRoot, "dist"));', after: true, inject: 'writeFileSync(join(packRoot, "dist/fs/s3/index.js"), "export {};void 0;\\n");', blocked: "isolated lifecycle-free package archive" },
  { name: "packed membership", anchor: "    const packedFiles =", inject: 'packed.delete("package/dist/fs/s3/index.js");', blocked: "offline tarball install without lifecycles" },
  { name: "packed public root declaration", anchor: "    const packedFiles =", inject: 'packed.delete("package/dist/index.d.ts");', blocked: "offline tarball install without lifecycles" },
  { name: "packed public HTTP declaration", anchor: "    const packedFiles =", inject: 'packed.delete("package/dist/fs/s3/http/index.d.ts");', blocked: "offline tarball install without lifecycles" },
  { name: "installed membership", anchor: '    writeFileSync(join(consumer, "runtime.mjs"),', inject: 'writeFileSync(join(installedRoot, "dist/unbound.js"), "unbound");', blocked: "plain Node packed imports and guard controls" },
  { name: "post-runtime membership", anchor: "    const compilerOptions =", inject: 'writeFileSync(join(installedRoot, "dist/unbound.js"), "unbound");', blocked: "strict public TypeScript consumer" },
  { name: "post-types membership", anchor: "    report.typecheck =", inject: 'writeFileSync(join(installedRoot, "dist/unbound.js"), "unbound");', blocked: "strict invalid consumer controls" },
  { name: "installed parent before initial reads", anchor: "    const installedRoot =", rootAlias: true, inject: 'const aliasFs = await import("node:fs"); aliasFs.renameSync(join(consumer, "node_modules"), join(consumer, "installed-alias-target")); aliasFs.symlinkSync("installed-alias-target", join(consumer, "node_modules"), "dir"); process.emit("archive-root-alias", join(consumer, "node_modules/@poe-platform/safe-bash"));', blocked: "plain Node packed imports and guard controls" },
  { name: "installed parent before runtime", anchor: '    writeFileSync(join(consumer, "runtime.mjs"),', rootAlias: true, inject: 'const aliasFs = await import("node:fs"); aliasFs.renameSync(join(consumer, "node_modules"), join(consumer, "installed-alias-target")); aliasFs.symlinkSync("installed-alias-target", join(consumer, "node_modules"), "dir"); process.emit("archive-root-alias", installedRoot);', blocked: "plain Node packed imports and guard controls" },
]) test(`actual committed verifier refuses ${scenario.name} drift before the next consumer`, { timeout: 180000 }, async () => {
  await withRepository(() => {}, async fixture => {
    const verifier = new URL("../packages/safe-bash/tests/integration/s3-http-exports/verify.mjs", import.meta.url).href;
    const verifierHash = digest(readRegularInput(authority, "tests/integration/s3-http-exports/verify.mjs", 300000));
    const code = `
      import assert from "node:assert/strict";
      import { createHash } from "node:crypto";
      import fs from "node:fs";
      import { registerHooks, syncBuiltinESMExports } from "node:module";
      const [verifier, expected, scenario, peerArtifact] = JSON.parse(process.argv[1]);
      let transformed = 0;
      let aliasedRoot;
      let rootAliasPayloadReads = 0;
      const markAlias = root => { aliasedRoot = root; };
      process.on("archive-root-alias", markAlias);
      const originalRead = fs.readFileSync;
      fs.readFileSync = function(filename, ...options) {
        if (aliasedRoot && typeof filename === "string" && (filename === aliasedRoot || filename.startsWith(aliasedRoot + "/"))) rootAliasPayloadReads += 1;
        return originalRead.call(this, filename, ...options);
      };
      syncBuiltinESMExports();
      const hook = registerHooks({ load(url, context, nextLoad) {
        const result = nextLoad(url, context);
        if (url !== verifier) return result;
        let source = Buffer.from(result.source).toString();
        assert.equal(createHash("sha256").update(source).digest("hex"), expected);
        assert.equal(source.split(scenario.anchor).length, 2);
        source = source.replace(scenario.anchor, scenario.after ? scenario.anchor + "\\n" + scenario.inject : scenario.inject + "\\n" + scenario.anchor);
        transformed += 1;
        return { ...result, source };
      } });
      try {
        const { verifyCommittedExports } = await import(verifier);
        const report = await verifyCommittedExports({ repository: process.cwd(), revision: "HEAD", peerArtifact });
        assert.equal(transformed, 1);
        process.stdout.write(JSON.stringify({ ...report, rootAliasPayloadReads }));
      } finally {
        hook.deregister();
        process.off("archive-root-alias", markAlias);
        fs.readFileSync = originalRead;
        syncBuiltinESMExports();
      }
    `;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", code, JSON.stringify([verifier, verifierHash, scenario, fixture.peerArtifact])], {
      cwd: fixture.repository, env: cleanEnvironment(fixture.output), encoding: "utf8", timeout: 90000, maxBuffer: 16 * 1024 * 1024,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const report = JSON.parse(result.stdout);
    console.log(JSON.stringify({ scenario: scenario.name, verifierHash, status: report.status, error: report.error, rootAliasPayloadReads: report.rootAliasPayloadReads, steps: report.steps.map(step => step.label) }));
    assert.equal(report.status, "fail", JSON.stringify(report));
    if (scenario.rootAlias) {
      assert.equal(report.rootAliasPayloadReads, 0);
      assert.match(report.error.message, /dist root/);
    } else assert.match(report.error.message, /dist continuity/);
    assert.equal(report.steps.some(step => step.label === scenario.blocked), false);
    assert.equal(existsSync(fixture.marker), false);
  });
});

test("archive admission authenticates bytes and rejects traversal, symlinks, and unbound entries", async () => {
  await withRepository(() => {}, async fixture => {
    const { tar } = resolveTools();
    const source = join(fixture.directory, "archive-source");
    mkdirSync(source);
    writeFileSync(join(source, "allowed.txt"), "synthetic admitted bytes");
    symlinkSync("allowed.txt", join(source, "link.txt"));
    const archive = join(fixture.directory, "control.tar");
    tar.c({ cwd: source, file: archive, sync: true, portable: true }, ["allowed.txt"]);
    const hash = digest(readFileSync(archive));
    await assert.rejects(readArchive(tar, archive, "0".repeat(64), () => assert.fail("must authenticate before entry admission")), /identity changed/);
    await assert.rejects(readArchive(tar, archive, hash, () => assert.fail("unbound entry")), /unbound entry/);
    tar.c({ cwd: source, file: archive, sync: true, portable: true }, ["link.txt"]);
    await assert.rejects(readArchive(tar, archive, digest(readFileSync(archive)), () => {}), /nonregular archive entry/);
    tar.c({ cwd: source, file: archive, sync: true, portable: true, prefix: "../escape" }, ["allowed.txt"]);
    await assert.rejects(readArchive(tar, archive, digest(readFileSync(archive)), () => {}), /nonliteral input path/);
  });
});

test("strict consumer origin admission rejects source and workspace fallback", async () => {
  await withRepository(() => {}, fixture => {
    const consumer = join(fixture.directory, "consumer");
    const installed = join(consumer, "node_modules/@poe-platform/safe-bash");
    const library = join(fixture.directory, "compiler/lib");
    for (const path of [installed, library]) mkdirSync(path, { recursive: true });
    const source = join(fixture.repository, packagePrefix, "src/index.ts");
    assert.throws(() => assertTypeOrigins([source], consumer, installed, library), /source fallback/);
  });
});

test("root opt-in mirrors use the rebound public declarations", () => {
  assert.deepEqual(distChecks.mirrorArchiveExportTargets({ types: "./dist/opt-in/entrypoints/yes.d.ts", import: "./dist/opt-in/entrypoints/yes.js" }), {
    types: "./dist/safe-bash-opt-in/entrypoints/yes.d.ts", import: "./dist/safe-bash-opt-in/entrypoints/yes.js"
  });
});
