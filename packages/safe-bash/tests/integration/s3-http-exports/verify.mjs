import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isBuiltin } from "node:module";
import { dirname, join, posix, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import typescript from "typescript";
import { canonicalFs, canonicalFsRoutes } from "../../../../package-lint/dist/bundle-policy.js";
import { rewriteModuleSpecifiers } from "../../../../../scripts/package-safe.mjs";
import { resolveBrowserShellBuild } from "../../../../../scripts/bundle-safe-bash.mjs";
import { capturePeerRuntimeFacts } from "../../plugins/qualified-current-release/peer.mjs";
import { assertAdmittedInputPath, assertLiteralInputPath, readRegularInput } from "../../../scripts/typecheck-integration-inputs.mjs";
import { assertArchiveDependencies, assertArchiveDependencyArtifacts, assertCanonicalRoot, assertDistContinuity, assertTypeOrigins, assertWorkspacePrerequisites, authority, bindWorkspacePrerequisites, captureDistBaseline, contained, copyRegularTree, digest, inspectCommittedCandidate, packagePrefix, prepareArchiveDependencies, readArchive, readDistInventory, resolveTools, stageArchiveDependencies, stageWorkspacePrerequisites } from "./committed-archive.mjs";

const fixtureRoot = dirname(fileURLToPath(import.meta.url));
const actualRepository = resolve(authority, "../..");
const canonicalAliases = new Map([
  ...canonicalFs.routes.map(route => [route.workspace, route.specifier]),
  ...Object.entries(resolveBrowserShellBuild(actualRepository).alias).filter(([, target]) => canonicalFsRoutes.some(route => route.specifier === target)),
]);

export function assertSnapshotInputs(snapshotRoot, committedFiles, { peer, generated = [], dependencies = [], prerequisites, fileSystem = { readdirSync, lstatSync, readFileSync } } = {}) {
  const expected = new Map([...committedFiles].map(([path, bytes]) => [path, digest(bytes)]));
  if (prerequisites) {
    assertWorkspacePrerequisites(prerequisites, snapshotRoot, fileSystem);
    for (const workspace of prerequisites.workspaces) for (const { path, sha256 } of workspace.files) {
      const destination = `${workspace.directory}/${path}`;
      if (expected.has(destination)) assert.equal(expected.get(destination), sha256, `workspace prerequisite authority conflict: ${destination}`);
      expected.set(destination, sha256);
    }
  }
  assertArchiveDependencyArtifacts(dependencies, fileSystem);
  for (const dependency of dependencies) if (["@poe-code/office-package", "@poe-code/compression"].includes(dependency.name)) {
    for (const { path, sha256 } of dependency.files) if (path.startsWith("dist/") && path.endsWith(".d.ts")) {
      const destination = "packages/" + dependency.name.split("/").at(-1) + "/" + path;
      assert.ok(!expected.has(destination), "shared archive declaration conflicts with committed input");
      expected.set(destination, sha256);
    }
  }
  for (const { path, sha256 } of peer?.files ?? []) {
    assertLiteralInputPath(path);
    for (const destination of [path, `${packagePrefix}/node_modules/poe-code/${path}`]) {
      if (expected.has(destination)) assert.equal(expected.get(destination), sha256, `snapshot authority conflict: ${destination}`);
      expected.set(destination, sha256);
    }
  }
  for (const { path, sha256 } of generated) {
    assertLiteralInputPath(path);
    assert.ok(path.startsWith("packages/safe-bash-command-op/dist/"), "generated prerequisite must remain inside op dist");
    assert.ok(!expected.has(path), `generated prerequisite conflicts with source: ${path}`);
    expected.set(path, sha256);
  }
  const paths = [];
  const visit = local => {
    for (const entry of fileSystem.readdirSync(join(snapshotRoot, local), { withFileTypes: true })) {
      const path = local ? `${local}/${entry.name}` : entry.name;
      if (path === "node_modules" || path === `${packagePrefix}/dist`) continue;
      assertLiteralInputPath(path);
      assert.ok(!entry.isSymbolicLink(), `snapshot input symlink: ${path}`);
      if (entry.isDirectory()) visit(path);
      else paths.push(path);
    }
  };
  visit("");
  assert.deepEqual(paths.sort(), [...expected.keys()].sort(), "snapshot contains missing or new committed inputs");
  for (const [path, sha256] of expected) {
    const bytes = readRegularInput(snapshotRoot, path, 16 * 1024 * 1024, fileSystem);
    if (committedFiles.has(path)) assert.deepEqual(bytes, committedFiles.get(path), `snapshot input changed: ${path}`);
    assert.equal(digest(bytes), sha256, `snapshot input changed: ${path}`);
  }
}

export function assertOpBuildDependency(root, expected, fileSystem = { readdirSync, lstatSync, readFileSync }) {
  assertCanonicalRoot(root, fileSystem);
  const paths = [];
  let visited = 0;
  const visit = directory => {
    assert.ok(++visited <= 10000, "op build dependency directory budget");
    for (const entry of fileSystem.readdirSync(join(root, directory), { withFileTypes: true })) {
      const path = directory ? `${directory}/${entry.name}` : entry.name;
      assertLiteralInputPath(path);
      assert.ok(!entry.isSymbolicLink(), `op build dependency symlink: ${path}`);
      if (entry.isDirectory()) visit(path);
      else {
        paths.push(path);
        assert.ok(paths.length <= expected.length, "op build dependency inventory drift");
      }
    }
  };
  visit("");
  assert.deepEqual(paths.sort(), expected.map(entry => entry.path).sort(), "op build dependency inventory drift");
  for (const { path, sha256 } of expected) assert.equal(digest(readRegularInput(root, path, 32 * 1024 * 1024, fileSystem)), sha256, `op build dependency bytes changed: ${path}`);
}

export function committedPeerImports(committedFiles, compiler, prerequisites) {
  const imports = new Set();
  const inputs = [...committedFiles].filter(([path]) => path.startsWith(`${packagePrefix}/src/`)).map(([, bytes]) => bytes);
  for (const workspace of prerequisites?.workspaces ?? []) for (const file of workspace.files)
    if (file.path.endsWith(".js") || file.path.endsWith(".mjs")) inputs.push(file.bytes);
  for (const bytes of inputs) {
    for (let { fileName } of compiler.preProcessFile(bytes.toString(), true).importedFiles) {
      fileName = canonicalAliases.get(fileName) ?? fileName;
      if (fileName === "poe-code" || fileName.startsWith("poe-code/")) imports.add(fileName);
    }
  }
  return [...imports].sort();
}

function nodeImportTarget(value) {
  if (value === null || typeof value === "string") return value;
  assert.ok(value && typeof value === "object" && !Array.isArray(value), "Unsupported private import target");
  for (const [condition, target] of Object.entries(value)) {
    if (!["node", "import", "default"].includes(condition)) continue;
    const selected = nodeImportTarget(target);
    if (selected !== undefined) return selected;
  }
}

export function prepareWorkspaceDistribution(distFiles, prerequisites, peer) {
  assertWorkspacePrerequisites(prerequisites);
  const records = new Map([...distFiles].map(([path, bytes]) => [`${packagePrefix}/${path}`, { bytes, sha256: digest(bytes) }]));
  for (const workspace of prerequisites.workspaces) for (const file of workspace.files)
    records.set(`${workspace.directory}/${file.path}`, { ...file, workspace });
  const files = new Map(), inputs = [], pending = [], queued = new Set(), outputs = new Map();
  const enqueue = source => {
    const record = records.get(source);
    assert.ok(record, `workspace distribution input is outside authenticated closure: ${source}`);
    const path = record.workspace
      ? `dist/internal/workspaces/${record.workspace.directory.slice("packages/".length)}/${source.slice(record.workspace.directory.length + "/dist/".length)}`
      : source.slice(packagePrefix.length + 1);
    assertLiteralInputPath(path);
    assert.ok(source.startsWith((record.workspace?.directory ?? packagePrefix) + "/dist/"), `workspace distribution input must be built: ${source}`);
    assert.ok(!outputs.has(path) || outputs.get(path) === source, `workspace distribution output collision: ${path}`);
    outputs.set(path, source);
    if (!queued.has(source)) {
      queued.add(source);
      assert.ok(queued.size <= 10000, "workspace distribution member budget");
      pending.push({ source, path, record });
    }
    return path;
  };
  for (const path of distFiles.keys()) enqueue(`${packagePrefix}/${path}`);
  const declarationPath = path => path.endsWith(".js") ? path.slice(0, -3) + ".d.ts" : path.endsWith(".mjs") ? path.slice(0, -4) + ".d.mts" : path.endsWith(".cjs") ? path.slice(0, -4) + ".d.cts" : path;
  let totalBytes = 0;
  for (let index = 0; index < pending.length; index++) {
    const { source, path, record } = pending[index];
    if (record.workspace) for (const asset of record.workspace.assets)
      enqueue(`${record.workspace.directory}/${asset}`);
    assert.equal(digest(record.bytes), record.sha256, `workspace distribution captured input changed: ${source}`);
    const declaration = [".d.ts", ".d.mts", ".d.cts"].some(suffix => path.endsWith(suffix));
    let bytes = Buffer.from(record.bytes);
    if (declaration || [".js", ".mjs", ".cjs"].some(suffix => path.endsWith(suffix))) {
      bytes = Buffer.from(rewriteModuleSpecifiers(source, bytes.toString(), specifier => {
        const canonical = canonicalFsRoutes.find(route => route.specifier === canonicalAliases.get(specifier));
        if (canonical) {
          assert.equal(peer?.entries?.[canonical.specifier], canonical.runtime.node, `workspace distribution canonical peer route: ${specifier}`);
          return canonical.specifier;
        }
        let target;
        if (specifier.startsWith(".")) target = posix.relative("/", posix.resolve("/", posix.dirname(source), specifier));
        else {
          const workspace = specifier.startsWith("#") ? record.workspace : prerequisites.workspaces.find(workspace => specifier === workspace.name || specifier.startsWith(workspace.name + "/"));
          if (!workspace) return specifier;
          const route = specifier.startsWith("#") ? specifier : specifier === workspace.name ? "." : "." + specifier.slice(workspace.name.length);
          const exports = specifier.startsWith("#") ? workspace.metadata.imports ?? {} : workspace.metadata.exports ?? {};
          let entry = exports[route], substitution;
          if (entry === undefined) for (const [pattern, value] of Object.entries(exports)) {
            const parts = pattern.split("*");
            if (parts.length === 2 && route.startsWith(parts[0]) && route.endsWith(parts[1])) {
              entry = value;
              substitution = route.slice(parts[0].length, route.length - parts[1].length);
              break;
            }
          }
          let selected = nodeImportTarget(declaration && entry?.types !== undefined ? entry.types : entry);
          if (selected === undefined && route === "." && workspace.metadata.exports === undefined)
            selected = declaration ? workspace.metadata.types : workspace.metadata.module ?? workspace.metadata.main;
          assert.ok(typeof selected === "string" && selected.startsWith("./dist/"), `workspace distribution missing built export: ${specifier}`);
          if (substitution !== undefined) selected = selected.replace("*", substitution);
          assertLiteralInputPath(selected.slice(2));
          target = `${workspace.directory}/${selected.slice(2)}`;
        }
        if (declaration) target = declarationPath(target);
        if (target.startsWith("packages/safe-fs/dist/")) {
          assert.ok(declaration && peer?.files?.some(file => file.path === target), `workspace distribution requires a canonical filesystem route: ${specifier}`);
          let relative = posix.relative(posix.dirname(`node_modules/@poe-platform/safe-bash/${path}`), `node_modules/poe-code/${target}`);
          if (relative.endsWith(".d.ts")) relative = relative.slice(0, -5) + ".js";
          return relative.startsWith(".") ? relative : "./" + relative;
        }
        const destination = enqueue(target);
        let relative = posix.relative(posix.dirname(path), destination);
        if (declaration) relative = relative.endsWith(".d.ts") ? relative.slice(0, -5) + ".js" : relative.endsWith(".d.mts") ? relative.slice(0, -6) + ".mjs" : relative;
        return relative.startsWith(".") ? relative : "./" + relative;
      }));
    }
    totalBytes += bytes.length;
    assert.ok(totalBytes <= 128 * 1024 * 1024, "workspace distribution byte budget");
    files.set(path, bytes);
    inputs.push({ source, sha256: record.sha256, path, outputSha256: digest(bytes) });
  }
  return { files, inputs };
}

export function bindPackedConsumer(consumer, packedFiles, peer, declarations, ts, fileSystem, dependencies = []) {
  assertArchiveDependencyArtifacts(dependencies, fileSystem);
  const facts = Object.hasOwn(peer, "profile") ? capturePeerRuntimeFacts(peer, consumer) : undefined;
  const binding = { files: {}, metadata: ["node_modules/@poe-platform/safe-bash/package.json", "node_modules/poe-code/package.json"], entries: {
    "@poe-platform/safe-bash": "node_modules/@poe-platform/safe-bash/dist/index.js", "@poe-platform/safe-bash/fs/s3/http": "node_modules/@poe-platform/safe-bash/dist/fs/s3/http/index.js",
    ...Object.fromEntries(Object.entries(peer.entries).map(([specifier, path]) => [specifier, `node_modules/poe-code/${path}`])),
  }, edges: {}, declarations: [], declarationEntries: {} };
  for (const path of packedFiles) binding.files[`node_modules/@poe-platform/safe-bash/${path}`] = digest(readRegularInput(consumer, `node_modules/@poe-platform/safe-bash/${path}`, 32 * 1024 * 1024, fileSystem));
  for (const { path, sha256 } of peer.files) binding.files[`node_modules/poe-code/${path}`] = sha256;
  const dependencyEntries = {};
  for (const dependency of dependencies) {
    binding.metadata.push(`node_modules/${dependency.name}/package.json`);
    for (const { path, sha256 } of dependency.files) binding.files[`node_modules/${dependency.name}/${path}`] = sha256;
    for (const [specifier, path] of Object.entries(dependency.entries)) dependencyEntries[specifier] = `node_modules/${dependency.name}/${path}`;
  }
  for (const [specifier, path] of declarations.publicEntries) binding.declarationEntries[specifier] = `node_modules/poe-code/${path}`;
  binding.declarations = [...declarations.declarations.keys()].map(path => `node_modules/poe-code/${path}`);
  const pending = Object.values(binding.entries);
  while (pending.length) {
    const local = pending.pop();
    if (Object.hasOwn(binding.edges, local)) continue;
    assert.ok(Object.keys(binding.edges).length < 1024, "Runtime closure exceeds member bound");
    assert.ok(Object.hasOwn(binding.files, local), `Unbound runtime input: ${local}`);
    const peerLocal = local.startsWith("node_modules/poe-code/") ? local.slice("node_modules/poe-code/".length) : undefined;
    const admitted = peerLocal === undefined ? undefined : facts?.edges[peerLocal];
    if (facts && peerLocal !== undefined) assert.ok(admitted, `Runtime importer is outside authenticated peer binding: ${local}`);
    const maximum = facts?.nativeAssets.find(asset => asset.path === peerLocal)?.maxBytes ?? 16 * 1024 * 1024;
    const bytes = readRegularInput(consumer, local, maximum, fileSystem);
    assert.equal(digest(bytes), binding.files[local], `Runtime input drift: ${local}`);
    const imports = new Set(admitted ? Object.keys(admitted) : []);
    const visit = node => {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) imports.add(node.moduleSpecifier.text);
      if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || ts.isIdentifier(node.expression) && node.expression.text === "require")) {
        assert.ok(node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0]), "Unbound dynamic runtime import");
        imports.add(node.arguments[0].text);
      }
      ts.forEachChild(node, visit);
    };
    if (!admitted) {
      const source = ts.createSourceFile(local, bytes.toString(), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
      assert.equal(source.parseDiagnostics.length, 0, `Invalid runtime syntax: ${local}`);
      visit(source);
    }
    const edges = binding.edges[local] = {};
    for (const specifier of imports) {
      if (isBuiltin(specifier)) { edges[specifier] = specifier.startsWith("node:") ? specifier : `node:${specifier}`; continue; }
      const nativeEdge = facts?.nativeEdges.find(edge => edge.importer === peerLocal && edge.specifier === specifier);
      let privateTarget;
      const privatePackage = ["@poe-platform/safe-bash", ...dependencies.map(dependency => dependency.name)].find(name => local.startsWith(`node_modules/${name}/`));
      if (specifier.startsWith("#") && privatePackage) {
        const manifestPath = `node_modules/${privatePackage}/package.json`;
        const manifestBytes = readRegularInput(consumer, manifestPath, 300000, fileSystem);
        assert.equal(digest(manifestBytes), binding.files[manifestPath], "Runtime package metadata drift");
        const imports = JSON.parse(manifestBytes).imports ?? {};
        assert.ok(Object.hasOwn(imports, specifier), `Unbound runtime dependency: ${specifier}`);
        const selected = nodeImportTarget(imports[specifier]);
        assert.ok(typeof selected === "string" && selected.startsWith("./"), "Unbound runtime private import target");
        assertLiteralInputPath(selected.slice(2));
        privateTarget = `node_modules/${privatePackage}/` + selected.slice(2);
      }
      if (specifier.startsWith("#")) assert.ok(nativeEdge || privateTarget, `Unbound runtime dependency: ${specifier}`);
      const target = privateTarget ?? (nativeEdge ? `node_modules/poe-code/${nativeEdge.target}` : specifier.startsWith(".") ? relative(consumer, resolve(consumer, dirname(local), specifier)) : binding.entries[specifier] ?? dependencyEntries[specifier]);
      assert.equal(typeof target, "string", `Unbound runtime dependency: ${specifier}`);
      if (facts?.nativeAssets.some(asset => target === `node_modules/poe-code/${asset.path}`)) assert.ok(nativeEdge, "Native peer assets require an authenticated private edge");
      if (admitted) assert.equal(target, `node_modules/poe-code/${admitted[specifier]}`, `Runtime edge differs from authenticated peer binding: ${local}`);
      assert.ok(Object.hasOwn(binding.files, target), `Runtime dependency outside authenticated packages: ${target}`);
      if (local.startsWith("node_modules/poe-code/")) assert.ok(target.startsWith("node_modules/poe-code/"), "Canonical peer dependency escaped its package");
      for (const dependency of dependencies) {
        const prefix = `node_modules/${dependency.name}/`;
        if (local.startsWith(prefix)) {
          const sharedCompression = (dependency.name === "@poe-code/compression" && ["dist/index.js", "dist/bytes.js"].includes(local.slice(prefix.length)) && ["pako", "safe-bash-byte-codec-engine"].includes(specifier) || dependency.name === "@poe-code/office-package" && ["dist/compression.js", "dist/runtime.js", "dist/zip-sync.js"].includes(local.slice(prefix.length)) && specifier === "@poe-code/compression" || dependency.name === "@poe-code/office-package" && ["dist/zip.js", "dist/zip-sync.js"].includes(local.slice(prefix.length)) && specifier === "safe-bash-checksum-engine/crc32") && target === dependencyEntries[specifier];
          assert.ok(target.startsWith(prefix) || sharedCompression, "Runtime dependency escaped its authenticated package");
        }
      }
      if (Object.hasOwn(dependencyEntries, specifier)) binding.entries[specifier] = target;
      edges[specifier] = target; pending.push(target);
    }
  }
  if (facts) capturePeerRuntimeFacts(peer, consumer);
  return binding;
}

export async function verifyCommittedExports({ repository = actualRepository, revision = "HEAD", reportPath, peerArtifact, dependencyArtifacts } = {}) {
  const tempRoot = realpathSync(mkdtempSync(join(tmpdir(), "safe-bash-http-exports-")));
  const steps = [];
  const report = {
    capturedAt: new Date().toISOString(), requestedRevision: revision, node: process.version,
    platform: process.platform, arch: process.arch, status: "running", steps,
    scope: "mechanical committed private-package ESM/declaration integration; no HTTP operations, root release packaging, or service acceptance",
    qualification: realpathSync(repository) === realpathSync(actualRepository) ? "actual-integrated-commit" : "synthetic-committed-fixture-not-release-qualification",
  };
  try {
    const candidate = inspectCommittedCandidate(repository, revision, tempRoot);
    const { environment, manifest } = candidate;
    const prerequisites = bindWorkspacePrerequisites(repository, candidate);
    report.workspacePrerequisites = { sourceCommit: prerequisites.sourceCommit,
      workspaces: prerequisites.workspaces.map(({ name, directory, files }) => ({ name, directory, files: files.map(({ path, sha256 }) => ({ path, sha256 })) })) };
    const localTypeEntries = candidate.files.has(`${packagePrefix}/src/fs/s3/http/types.ts`) ? ["dist/fs/s3/http/types.d.ts"] : [];
    let peer, peerDeclarations, peerApi;
    if (manifest.peerDependencies?.["poe-code"]) {
      const checkout = peerArtifact === undefined && manifest.poeCode?.integration?.peerProfile === "checkout-root";
      assert.ok(checkout || typeof peerArtifact === "string", "Canonical-peer candidate requires an explicit published-peer artifact unless its manifest selects checkout-root");
      const { createPeerBinding } = await import("../../../scripts/typecheck-consumers.mjs");
      peerApi = await import("../../plugins/qualified-current-release/peer.mjs");
      const peerAuthority = join(repository, packagePrefix);
      assert.deepEqual(candidate.files.get(`${packagePrefix}/package.json`), readRegularInput(peerAuthority, "package.json", 300000), "Peer binding requires the selected committed package metadata");
      assert.deepEqual(candidate.files.get("package-lock.json"), readRegularInput(repository, "package-lock.json", 16 * 1024 * 1024), "Peer binding requires the selected committed workspace lock");
      if (manifest.poeCode?.integration?.peerProfile === "checkout-root") assert.deepEqual(candidate.files.get("package.json"), readRegularInput(repository, "package.json", 300000), "Peer binding requires the selected committed root metadata");
      report.peerPrerequisite = checkout ? "Existing matching root npm run build outputs, including the canonical shared SafeJS bundle; no implicit build, registry fallback or published-version qualification" : "Explicit matching peer artifact and built declaration/runtime tooling";
      peerDeclarations = createPeerBinding(peerAuthority, manifest, new Map(), committedPeerImports(candidate.files, typescript, prerequisites));
      peer = peerApi.bindPeerArtifact({ root: peerAuthority, artifact: peerArtifact, declarations: { peer: peerDeclarations }, checkout });
      if (peer.profile === "packed-root" || peer.profile === "checkout-root") assert.equal(peer.metadataSha256, digest(candidate.files.get("package.json")), "Peer root metadata differs from the committed root");
      report.peer = peer;
      report.scope += checkout ? "; manifest-selected built checkout peer, not published peer-range satisfaction" : "; explicit canonical peer artifact, not published peer-range satisfaction for a development root";
    }
    report.sourceCommit = candidate.sourceCommit;
    report.blobReads = candidate.blobReads;
    report.withheldPaths = candidate.withheldPaths;
    const run = (label, command, args, cwd, expectedStatus = 0) => {
      const started = performance.now();
      const result = spawnSync(command, args, { cwd, env: environment, encoding: "utf8", timeout: 90000, maxBuffer: 16 * 1024 * 1024 });
      steps.push({ label, command, args, cwd, status: result.status, signal: result.signal,
        durationMs: Math.round(performance.now() - started), stdout: result.stdout, stderr: result.stderr });
      assert.ifError(result.error);
      assert.equal(result.signal, null, `${label} terminated by signal`);
      assert.equal(result.status, expectedStatus, `${label}\n${result.stdout}\n${result.stderr}`);
      return result.stdout.trim();
    };
    report.harness = Object.fromEntries(["verify.mjs", "committed-archive.mjs", "exports.test.ts", "archive-controls.test.mjs", "fixtures/runtime.mjs", "fixtures/consumer.ts.fixture", "fixtures/invalid.ts.fixture"].map(path => [path, digest(readRegularInput(fixtureRoot, path, 300000))]));
    const tools = resolveTools();
    const dependencies = await prepareArchiveDependencies(candidate, tools, tempRoot, { artifacts: dependencyArtifacts, prerequisites });
    report.dependencies = dependencies.map(({ files, ...binding }) => ({ ...binding, files: files.map(({ path, sha256 }) => ({ path, sha256 })) }));
    report.tools = { packages: tools.identities, npmCli: tools.npmCli, node: process.execPath };
    for (const [name, identity] of Object.entries(tools.identities)) {
      const lockPath = relative(actualRepository, identity.root);
      assertLiteralInputPath(lockPath);
      assert.equal(candidate.lock.packages[lockPath]?.version, identity.version, `workspace lock does not bind installed ${name}: ${lockPath}`);
    }
    const staging = join(tempRoot, "committed-inputs");
    const snapshotRoot = join(tempRoot, "snapshot");
    const snapshot = join(snapshotRoot, packagePrefix);
    const consumer = join(tempRoot, "consumer");
    for (const directory of [staging, snapshotRoot, consumer]) mkdirSync(directory);
    const archivePaths = [...candidate.files.keys()].sort();
    report.archivePaths = archivePaths;
    for (const [path, bytes] of candidate.files) {
      mkdirSync(dirname(join(staging, path)), { recursive: true });
      writeFileSync(join(staging, path), bytes);
    }
    const sourceTar = join(tempRoot, "committed-source.tar");
    tools.tar.c({ cwd: staging, file: sourceTar, sync: true, portable: true, noPax: true }, archivePaths);
    const archiveBytes = readRegularInput(tempRoot, "committed-source.tar", 128 * 1024 * 1024);
    report.archive = { sha256: digest(archiveBytes), bytes: archiveBytes.length, method: "exact admitted Git blobs, verified object IDs; no git-archive attributes or live source overlay" };
    const extracted = await readArchive(tools.tar, sourceTar, report.archive.sha256, path => assert.ok(candidate.files.has(path), `unadmitted source archive path: ${path}`));
    assert.deepEqual([...extracted.keys()].sort(), archivePaths, "source archive inventory drift");
    for (const [path, bytes] of extracted) {
      assert.deepEqual(bytes, candidate.files.get(path), `source archive drift: ${path}`);
      mkdirSync(dirname(join(snapshotRoot, path)), { recursive: true });
      writeFileSync(join(snapshotRoot, path), bytes);
    }
    stageArchiveDependencies(dependencies, snapshotRoot);
    stageWorkspacePrerequisites(prerequisites, snapshotRoot);
    for (const dependency of dependencies) if (["@poe-code/office-package", "@poe-code/compression"].includes(dependency.name)) {
      for (const { path, bytes } of dependency.files) if (path.startsWith("dist/") && path.endsWith(".d.ts")) {
        const destination = join(snapshotRoot, "packages", dependency.name.split("/").at(-1), path);
        mkdirSync(dirname(destination), { recursive: true });
        writeFileSync(destination, bytes, { flag: "wx" });
      }
    }
    let opGenerated = [];
    const opTools = new Map();
    const opToolTrees = [];
    const assertSnapshot = stagedPeer => {
      assertSnapshotInputs(snapshotRoot, candidate.files, { peer: stagedPeer, generated: opGenerated, dependencies, prerequisites });
      for (const { root, files } of opToolTrees) assertOpBuildDependency(root, files);
      assertArchiveDependencies(dependencies, snapshotRoot);
      assert.equal(digest(readRegularInput(tempRoot, "committed-source.tar", 128 * 1024 * 1024)), report.archive.sha256);
    };
    assertSnapshot();
    report.tools.copied = {};
    for (const [name, root] of Object.entries(tools.packages)) report.tools.copied[name] = copyRegularTree(root, join(snapshotRoot, "node_modules", name));
    const compiler = join(snapshotRoot, "node_modules/typescript/bin/tsc");
    if (peer) {
      peerApi.stagePeerArtifact(peer, snapshot);
      for (const { path, sha256 } of peer.files) {
        const bytes = readRegularInput(join(snapshot, "node_modules/poe-code"), path, 16 * 1024 * 1024);
        assert.equal(digest(bytes), sha256);
        if (candidate.files.has(path)) assert.deepEqual(bytes, candidate.files.get(path));
        else if (existsSync(join(snapshotRoot, path))) assert.equal(digest(readRegularInput(snapshotRoot, path, 16 * 1024 * 1024)), sha256, `peer prerequisite authority conflict: ${path}`);
        else { mkdirSync(dirname(join(snapshotRoot, path)), { recursive: true }); writeFileSync(join(snapshotRoot, path), bytes, { flag: "wx" }); }
      }
    }
    const bundleOp = candidate.files.has(`${packagePrefix}/src/commands/op/index.ts`);
    if (candidate.opManifest) {
      const dependencies = candidate.opManifest.dependencies ?? {};
      const nativeTool = `@esbuild/${process.platform}-${process.arch}`;
      for (const name of [...Object.keys(dependencies), ...(bundleOp ? [nativeTool] : [])]) {
        assertLiteralInputPath(name);
        const root = join(actualRepository, "node_modules", name);
        const metadata = JSON.parse(readRegularInput(root, "package.json", 300000));
        const locked = candidate.lock.packages[`node_modules/${name}`];
        assert.equal(metadata.name, name);
        assert.equal(metadata.version, locked?.version, `committed op build dependency version: ${name}`);
        assert.deepEqual(metadata.dependencies ?? {}, {}, "op build dependency requires explicit transitive closure");
        if (name === nativeTool) assert.equal(candidate.lock.packages["node_modules/esbuild"]?.optionalDependencies?.[name], metadata.version, "native bundler must match committed esbuild");
        const destination = join(snapshotRoot, "node_modules", name);
        const files = copyRegularTree(root, destination, undefined, name === nativeTool ? ["bin/esbuild"] : []);
        opToolTrees.push({ root: destination, files });
        for (const { path, sha256 } of files) opTools.set(`node_modules/${name}/${path}`, sha256);
      }
      report.op = { inputs: [...candidate.files.keys()].filter(path => path.startsWith("packages/safe-bash-command-op/")), tools: Object.fromEntries(opTools) };
    }
    run("TypeScript version", process.execPath, [compiler, "--version"], snapshot);
    if (candidate.opManifest) {
      run("isolated committed op compiler build", process.execPath, [compiler, "-p", "tsconfig.json"], join(snapshotRoot, "packages/safe-bash-command-op"));
      opGenerated = readDistInventory(join(snapshotRoot, "packages/safe-bash-command-op")).map(({ path, sha256 }) => ({ path: `packages/safe-bash-command-op/${path}`, sha256 }));
      report.op.emitted = opGenerated;
    }
    run("committed output guard", process.execPath, [join(snapshotRoot, "scripts/guard-package-dist.mjs")], snapshot);
    run("committed boundary owner authentication", process.execPath, ["--input-type=module", "-e", "const {loadBoundaries}=await import(process.argv[1]); loadBoundaries(process.cwd());", pathToFileURL(join(snapshot, "scripts/integration-inputs.mjs")).href], snapshot);
    report.build = { command: manifest.scripts.build, execution: "committed output guard + committed owner authentication + committed guarded compiler entrypoint; private workspace assets come from authenticated build prerequisites; held filename census authenticated from Git tree metadata, never materialized", scope: "Core archive only; the declared optional postbuild hook is not executed and dist/opt-in is excluded" };
    run("isolated committed compiler build", process.execPath, ["scripts/build.mjs"], snapshot);
    if (bundleOp) {
      assert.ok(candidate.opManifest, "private op bundle requires committed source prerequisite");
      const binary = join(snapshotRoot, "node_modules", `@esbuild/${process.platform}-${process.arch}/bin/esbuild`);
      chmodSync(binary, 0o755);
      const metafile = join(tempRoot, "op-bundle.json");
      run("isolated committed op runtime bundle", binary, [join(snapshot, "src/commands/op/index.ts"), "--bundle", "--platform=node", "--target=es2022", "--format=esm", "--sourcemap", "--external:poe-code/*",
        ...[...canonicalAliases].map(([workspace, specifier]) => `--alias:${workspace}=${specifier}`),
        ...Object.keys(manifest.poeCode?.integration?.privateWorkspaces ?? {}).map(name => `--external:${name}`),
        `--alias:safe-bash-command-op=${join(snapshotRoot, "packages/safe-bash-command-op/src/index.ts")}`, `--outfile=${join(snapshot, "dist/commands/op/index.js")}`, `--metafile=${metafile}`], snapshot);
      const metadata = JSON.parse(readRegularInput(tempRoot, "op-bundle.json", 1024 * 1024));
      const generated = new Map(opGenerated.map(({ path, sha256 }) => [path, sha256]));
      for (const input of Object.keys(metadata.inputs)) {
        const path = relative(snapshotRoot, resolve(snapshot, input));
        assertLiteralInputPath(path);
        const expected = candidate.files.has(path) ? digest(candidate.files.get(path)) : opTools.get(path) ?? generated.get(path);
        assert.ok(expected, `unbound op bundle input: ${path}`);
        assert.equal(digest(readRegularInput(snapshotRoot, path, 32 * 1024 * 1024)), expected);
      }
      report.op.bundleInputs = metadata.inputs;
    }
    assertSnapshot(peer);
    const distribution = prepareWorkspaceDistribution(new Map(readDistInventory(snapshot).map(({ path, sha256 }) => {
      const bytes = readRegularInput(snapshot, path, 32 * 1024 * 1024);
      assert.equal(digest(bytes), sha256, `workspace distribution compiled input changed: ${path}`);
      return [path, bytes];
    })), prerequisites, peer);
    for (const [path, bytes] of distribution.files) {
      mkdirSync(dirname(join(snapshot, path)), { recursive: true });
      writeFileSync(join(snapshot, path), bytes);
    }
    report.workspaceDistribution = { inputs: distribution.inputs, files: distribution.files.size };
    const distIdentity = Object.freeze({ sourceCommit: candidate.sourceCommit, archiveSha256: report.archive.sha256 });
    const baseline = captureDistBaseline(snapshot, distIdentity);
    report.distBaseline = baseline;
    report.distChecks = [];
    const checkDist = (label, files) => {
      assertDistContinuity(baseline, files, distIdentity);
      report.distChecks.push(label);
    };
    assertSnapshot(peer);
    const packRoot = join(tempRoot, "package-to-pack");
    mkdirSync(packRoot);
    for (const path of ["package.json", "README.md"]) writeFileSync(join(packRoot, path), candidate.files.get(`${packagePrefix}/${path}`));
    copyRegularTree(join(snapshot, "dist"), join(packRoot, "dist"));
    checkDist("copied", readDistInventory(packRoot));
    const tarball = join(tempRoot, "safe-bash.tgz");
    run("isolated lifecycle-free package archive", process.execPath, ["-e", "require(process.argv[1])(process.argv[2], {ignoreScripts:true,offline:true}).then(bytes=>require('node:fs').writeFileSync(process.argv[3],bytes)).catch(error=>{console.error(error);process.exitCode=1});", tools.pack, packRoot, tarball], packRoot);
    const packedHash = digest(readRegularInput(tempRoot, "safe-bash.tgz", 128 * 1024 * 1024));
    const expectedPackedPaths = new Set(baseline.files.map(entry => entry.path));
    const packed = await readArchive(tools.tar, tarball, packedHash, path => {
      assert.ok(path.startsWith("package/"), `package archive prefix: ${path}`);
      const local = path.slice("package/".length);
      if (local.startsWith("dist/")) assertAdmittedInputPath(`src/${local.slice(5)}`, candidate.boundaries);
      assert.ok(["package.json", "README.md"].includes(local) || expectedPackedPaths.has(local), `dist continuity unadmitted packed input: ${path}`);
    });
    const packedFiles = [...packed.keys()].map(path => path.slice("package/".length)).sort();
    checkDist("packed", packedFiles.filter(path => path.startsWith("dist/")).map(path => ({ path, sha256: digest(packed.get(`package/${path}`)) })));
    checkDist("copied after pack", readDistInventory(packRoot));
    for (const required of ["dist/index.js", "dist/index.d.ts", "dist/fs/s3/http/index.js", "dist/fs/s3/http/index.d.ts", ...localTypeEntries]) assert.ok(packedFiles.includes(required), `Missing packed ${required}`);
    for (const path of packedFiles) assert.deepEqual(packed.get(`package/${path}`), readRegularInput(packRoot, path, 32 * 1024 * 1024), `packed file drift: ${path}`);
    report.package = { name: manifest.name, version: manifest.version, fileCount: packedFiles.length, sha256: packedHash, runtimeDependencies: manifest.dependencies ?? {}, peerDependencies: manifest.peerDependencies ?? {}, exports: manifest.exports, files: packedFiles };
    writeFileSync(join(consumer, "package.json"), JSON.stringify({ name: "s3-http-export-consumer", private: true, type: "module" }));
    assertArchiveDependencyArtifacts(dependencies);
    run("offline tarball install without lifecycles", process.execPath, [tools.npmCli, "install", "--prefix", consumer, "--workspaces=false", "--offline", "--ignore-scripts", "--omit=dev", "--no-package-lock", "--no-audit", "--no-fund", ...(peer ? ["--legacy-peer-deps"] : []), tarball, ...dependencies.map(binding => binding.tarball)], consumer);
    assertArchiveDependencies(dependencies, consumer);
    if (peer) {
      peerApi.stagePeerArtifact(peer, consumer);
      peerApi.assertPeerArtifact(peer, consumer);
      report.peerInstallation = "explicit authenticated public closure after private-package install; npm peer resolution disabled, not a full root install graph qualification";
    }
    const installedRoot = join(consumer, "node_modules/@poe-platform/safe-bash");
    assertCanonicalRoot(installedRoot);
    assert.equal(lstatSync(installedRoot).isSymbolicLink(), false);
    assert.equal(existsSync(join(installedRoot, "src")), false);
    assert.deepEqual(JSON.parse(readRegularInput(installedRoot, "package.json", 300000)), manifest);
    for (const path of packedFiles) {
      assert.ok(contained(realpathSync(installedRoot), realpathSync(join(installedRoot, path))));
      assert.deepEqual(readRegularInput(installedRoot, path, 32 * 1024 * 1024), packed.get(`package/${path}`), `installed file drift: ${path}`);
    }
    writeFileSync(join(consumer, "runtime.mjs"), readRegularInput(fixtureRoot, "fixtures/runtime.mjs", 100000));
    checkDist("before runtime", readDistInventory(installedRoot));
    assertArchiveDependencies(dependencies, consumer);
    let bindingPath;
    if (peer) {
      const ts = (await import(pathToFileURL(join(tools.packages.typescript, "lib/typescript.js")).href)).default;
      const binding = bindPackedConsumer(consumer, packedFiles, peer, peerDeclarations, ts, undefined, dependencies);
      bindingPath = join(consumer, "binding.json"); writeFileSync(bindingPath, JSON.stringify(binding)); report.peerRuntimeBinding = binding;
    }
    report.runtime = JSON.parse(run("plain Node packed imports and guard controls", process.execPath, [join(consumer, "runtime.mjs"), join(repository, packagePrefix, "src/fs/s3/http/index.ts"), ...(bindingPath ? [bindingPath] : [])], consumer));
    for (const name of ["@types/node", "undici-types"]) copyRegularTree(tools.packages[name], join(consumer, "node_modules", name));
    const compilerOptions = { target: "ES2023", module: "NodeNext", moduleResolution: "NodeNext", strict: true,
      noUncheckedIndexedAccess: true, exactOptionalPropertyTypes: true, verbatimModuleSyntax: true, skipLibCheck: false, noEmit: true, types: ["node"],
      paths: { buffer: ["./node_modules/@types/node/buffer.d.ts"] } };
    for (const basename of ["consumer", "invalid"]) {
      let source = readRegularInput(fixtureRoot, `fixtures/${basename}.ts.fixture`, 100000);
      if (basename === "consumer" && peer) {
        const imports = [...peerDeclarations.publicEntries.keys()].map(specifier => `import type {} from ${JSON.stringify(specifier)};\n`).join("");
        source = Buffer.concat([Buffer.from(imports), source]);
      }
      writeFileSync(join(consumer, `${basename}.ts`), source);
      writeFileSync(join(consumer, `tsconfig.${basename}.json`), JSON.stringify({ compilerOptions, files: [`${basename}.ts`] }));
    }
    checkDist("before strict types", readDistInventory(installedRoot));
    assertArchiveDependencies(dependencies, consumer);
    const typeFiles = run("strict public TypeScript consumer", process.execPath, [compiler, "-p", "tsconfig.consumer.json", "--listFiles", "--pretty", "false"], consumer).split("\n");
    assertTypeOrigins(typeFiles, consumer, installedRoot, join(snapshotRoot, "node_modules/typescript/lib"));
    if (peer) {
      peerApi.assertPeerDeclarationFiles(peer, typeFiles, consumer);
      for (const entrypoint of peerDeclarations.publicEntries.values()) assert.ok(typeFiles.includes(join(consumer, "node_modules/poe-code", entrypoint)), `Types did not resolve canonical peer ${entrypoint}`);
    }
    for (const entrypoint of ["dist/index.d.ts", "dist/fs/s3/http/index.d.ts", ...localTypeEntries]) assert.ok(typeFiles.includes(join(installedRoot, entrypoint)), `Types did not resolve ${entrypoint}`);
    report.typecheck = { compilerOptions, files: typeFiles, rootAndSubpathTypes: 4, sourceFallback: false };
    checkDist("before invalid types", readDistInventory(installedRoot));
    assertArchiveDependencies(dependencies, consumer);
    const diagnostics = run("strict invalid consumer controls", process.execPath, [compiler, "-p", "tsconfig.invalid.json", "--pretty", "false"], consumer, 2);
    const diagnosticCodes = [...diagnostics.matchAll(/error TS(\d+):/gu)].map(match => Number(match[1])).sort();
    assert.deepEqual(diagnosticCodes, [2322, 2345, 2741]);
    report.typecheck.negativeDiagnosticCodes = diagnosticCodes;
    if (peer) {
      peerApi.assertPeerArtifact(peer, consumer); peerApi.assertPeerArtifact(peer, snapshot);
      for (const { path, sha256 } of peer.files) assert.equal(digest(readRegularInput(snapshotRoot, path, 16 * 1024 * 1024)), sha256, "Canonical build peer changed");
    }
    assertSnapshot(peer);
    assertArchiveDependencies(dependencies, consumer);
    for (const [label, root] of [["final built", snapshot], ["final copied", packRoot], ["final installed", installedRoot]]) checkDist(label, readDistInventory(root));
    assert.equal(digest(readRegularInput(tempRoot, "safe-bash.tgz", 128 * 1024 * 1024)), packedHash);
    report.status = "pass";
  } catch (error) {
    report.status = "fail";
    report.error = { name: error.name, message: error.message, stack: error.stack };
  } finally {
    report.completedAt = new Date().toISOString();
    if (reportPath) writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    rmSync(tempRoot, { recursive: true, force: true });
  }
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = await verifyCommittedExports({ revision: process.argv[2] ?? "HEAD", reportPath: process.argv[3] ? resolve(process.argv[3]) : undefined, peerArtifact: process.argv[4] ? resolve(process.argv[4]) : undefined });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (report.status !== "pass") process.exitCode = 1;
}
