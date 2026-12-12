import assert from "node:assert/strict";
import { execFileSync, spawn as spawnChild } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const gitLocalVariablesByPath = new Map();
const dependencyFields = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
const identityFields = ["dev", "ino", "mode", "size", "nlink", "mtimeMs", "ctimeMs"];
const compareNames = (left, right) => left < right ? -1 : left > right ? 1 : 0;

function throwFailures(failures, message) {
  if (failures.length > 1) throw new AggregateError(failures, message);
  if (failures.length) throw failures[0];
}

function directory(directoryPath, fileSystem) {
  const metadata = fileSystem.lstatSync(directoryPath);
  assert.ok(metadata.isDirectory() && !metadata.isSymbolicLink(), `Not a regular directory: ${directoryPath}`);
  assert.equal(fileSystem.realpathSync(directoryPath), directoryPath, `Noncanonical directory: ${directoryPath}`);
  const names = fileSystem.readdirSync(directoryPath);
  assert.equal(new Set(names.map(name => name.toLowerCase())).size, names.length, `Case aliases: ${directoryPath}`);
  return names;
}

export function readManifest(directoryPath, filename = "package.json", fileSystem = fs) {
  const names = directory(directoryPath, fileSystem);
  if (!names.includes(filename)) {
    assert.ok(!names.some(name => name.toLowerCase() === filename.toLowerCase()), `Manifest alias: ${filename}`);
    return undefined;
  }
  const filenamePath = path.join(directoryPath, filename);
  const before = fileSystem.lstatSync(filenamePath);
  assert.ok(before.isFile() && !before.isSymbolicLink() && before.nlink === 1, `Nonregular manifest: ${filenamePath}`);
  assert.ok(before.size <= 1024 * 1024, `Manifest exceeds 1MiB: ${filenamePath}`);
  assert.equal(fileSystem.realpathSync(filenamePath), filenamePath);
  const descriptor = fileSystem.openSync(filenamePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  const failures = [];
  let text;
  try {
    const opened = fileSystem.fstatSync(descriptor);
    for (const field of identityFields) assert.equal(opened[field], before[field], `Manifest identity: ${field}`);
    const bytes = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = fileSystem.readSync(descriptor, bytes, offset, bytes.length - offset, offset);
      assert.ok(count > 0, "Short manifest read");
      offset += count;
    }
    const after = fileSystem.fstatSync(descriptor);
    for (const field of identityFields) assert.equal(after[field], before[field], `Manifest identity: ${field}`);
    text = bytes.toString("utf8");
  } catch (error) {
    failures.push(error);
  }
  try { fileSystem.closeSync(descriptor); } catch (error) { failures.push(error); }
  throwFailures(failures, "Manifest read and close failed");
  const manifest = JSON.parse(text);
  assert.ok(manifest && typeof manifest === "object" && !Array.isArray(manifest), `Invalid manifest: ${filenamePath}`);
  return manifest;
}

function stableVersion(value) {
  assert.equal(typeof value, "string", "A stable workspace dependency needs a version");
  assert.match(value, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, `Unsupported stable version: ${value}`);
  const parts = value.split(".").map(Number);
  assert.ok(parts.every(Number.isSafeInteger), "Version component exceeds safe integer");
  return parts;
}

export function matchesWorkspaceRange(specifier, version) {
  if (specifier === "*") return true;
  assert.equal(typeof specifier, "string");
  if (specifier.startsWith("npm:")) return false;
  const caret = specifier.startsWith("^");
  const lower = stableVersion(caret ? specifier.slice(1) : specifier);
  const actual = stableVersion(version);
  if (!caret) return actual.every((part, index) => part === lower[index]);
  const difference = actual.findIndex((part, index) => part !== lower[index]);
  if (difference >= 0 && actual[difference] < lower[difference]) return false;
  if (lower[0] > 0) return actual[0] === lower[0];
  if (lower[1] > 0) return actual[0] === 0 && actual[1] === lower[1];
  return actual.every((part, index) => part === lower[index]);
}

function validateBuildConfiguration(configuration, names) {
  assert.ok(configuration && typeof configuration === "object");
  assert.ok(Object.keys(configuration).every(key => ["$schema", "globalDependencies", "tasks"].includes(key)), "Unsupported global build configuration");
  if (configuration.globalDependencies !== undefined) assert.ok(Array.isArray(configuration.globalDependencies) && configuration.globalDependencies.every(value => typeof value === "string"));
  assert.ok(configuration.tasks && typeof configuration.tasks === "object" && !Array.isArray(configuration.tasks));
  assert.ok(Object.hasOwn(configuration.tasks, "build"), "Missing build task configuration");
  for (const [name, task] of Object.entries(configuration.tasks)) {
    if (name !== "build" && !name.endsWith("#build")) continue;
    if (name !== "build") assert.ok(names.has(name.slice(0, -6)), `Unknown build override: ${name}`);
    assert.ok(task && typeof task === "object" && !Array.isArray(task));
    assert.ok(Object.keys(task).every(key => ["dependsOn", "inputs", "outputs", "cache", "env"].includes(key)), `Unsupported build task configuration: ${name}`);
    assert.deepEqual(task.dependsOn, ["^build"], `Unsupported build dependencies: ${name}`);
    for (const field of ["inputs", "outputs"]) {
      if (task[field] !== undefined) assert.ok(Array.isArray(task[field]) && task[field].every(value => typeof value === "string"));
    }
    if (task.env !== undefined) assert.ok(Array.isArray(task.env) && task.env.every(value => typeof value === "string"
      && value.length > 0 && !"0123456789".includes(value[0])
      && [...value].every(character => "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_".includes(character))), `Unsupported build environment: ${name}`);
    if (task.cache !== undefined) assert.equal(typeof task.cache, "boolean");
  }
}

export function createWorkspaceBuildPlan(rootDirectory, fileSystem = fs) {
  const root = path.resolve(rootDirectory);
  const rootManifest = readManifest(root, "package.json", fileSystem);
  assert.ok(rootManifest, "Missing root package.json");
  const declarations = rootManifest.workspaces;
  assert.ok(Array.isArray(declarations), "Expected workspace declarations");
  const allPackages = declarations.length === 1 && declarations[0] === "packages/*";
  if (!allPackages) {
    assert.equal(new Set(declarations).size, declarations.length, "Duplicate workspace declaration");
    for (const declaration of declarations) {
      assert.ok(typeof declaration === "string" && declaration.startsWith("packages/")
        && declaration.slice(9).length > 0 && !declaration.slice(9).startsWith(".")
        && !["/", "\\", "*", "?", "[", "]", "{", "}"].some(character => declaration.slice(9).includes(character)), "Unsupported workspace layout");
    }
  }
  const rootNames = directory(root, fileSystem);
  assert.ok(!rootNames.some(name => name.toLowerCase() === "turbo.jsonc"), "Unsupported turbo.jsonc");
  assert.ok(rootNames.includes("packages"), "Missing literal packages directory");
  let configuration = readManifest(root, "turbo.json", fileSystem);
  const packagesDirectory = path.join(root, "packages");
  const names = directory(packagesDirectory, fileSystem).sort(compareNames);
  if (!allPackages) for (const declaration of declarations) {
    assert.ok(names.includes(declaration.slice(9)), "Missing declared workspace: " + declaration);
  }
  const workspaces = [], manifestless = [];
  for (const name of names) {
    if (!allPackages && !declarations.includes(`packages/${name}`)) continue;
    if (name.startsWith(".") || name === "node_modules") continue;
    assert.ok(!name.includes("\\"), `Unsupported workspace spelling: ${name}`);
    const workspaceDirectory = path.join(packagesDirectory, name);
    const metadata = fileSystem.lstatSync(workspaceDirectory);
    assert.ok(!metadata.isSymbolicLink(), `Workspace symlink: ${name}`);
    if (!metadata.isDirectory()) continue;
    const entries = directory(workspaceDirectory, fileSystem);
    assert.ok(!entries.some(entry => ["turbo.json", "turbo.jsonc"].includes(entry.toLowerCase())), `Unsupported local Turbo configuration: ${name}`);
    const manifest = readManifest(workspaceDirectory, "package.json", fileSystem);
    if (!manifest) { manifestless.push(`packages/${name}`); continue; }
    assert.equal(typeof manifest.name, "string", `Missing workspace name: ${name}`);
    assert.ok(manifest.name.length > 0);
    const scripts = manifest.scripts ?? {};
    assert.ok(scripts && typeof scripts === "object" && !Array.isArray(scripts));
    for (const event of ["prebuild", "build", "postbuild"]) {
      if (scripts[event] !== undefined) assert.ok(typeof scripts[event] === "string" && scripts[event].trim().length > 0, `Invalid ${event}: ${manifest.name}`);
    }
    workspaces.push({ name: manifest.name, path: `packages/${name}`, version: manifest.version, build: scripts.build ?? null, manifest });
  }
  const byName = new Map(workspaces.map(workspace => [workspace.name, workspace]));
  assert.equal(byName.size, workspaces.length, "Duplicate workspace names");
  if (!allPackages) configuration = { ...configuration, tasks: Object.fromEntries(
    Object.entries(configuration.tasks).filter(([task]) => !task.includes("#") || task.startsWith("//#") || byName.has(task.slice(0, task.indexOf("#"))))
  ) };
  validateBuildConfiguration(configuration, byName);
  const edges = [], dependencies = new Map(workspaces.map(workspace => [workspace.name, new Set()]));
  for (const workspace of workspaces) {
    const references = new Map();
    for (const field of dependencyFields) {
      const entries = workspace.manifest[field] ?? {};
      assert.ok(entries && typeof entries === "object" && !Array.isArray(entries));
      for (const [name, specifier] of Object.entries(entries)) {
        assert.equal(typeof specifier, "string", `Invalid dependency: ${workspace.name} -> ${name}`);
        if (!byName.has(name)) continue;
        if (field === "peerDependencies") assert.ok(workspace.manifest.peerDependenciesMeta?.[name]?.optional === true, `Unsupported internal peer dependency: ${name}`);
        if (references.has(name)) assert.equal(references.get(name), specifier, `Conflicting local dependency ranges: ${name}`);
        references.set(name, specifier);
        if (specifier.startsWith("npm:")) {
          // npm can link an alias key to a workspace. Follow the nearest installed
          // package, preserving published copies that shadow the root link.
          let current = path.join(root, workspace.path);
          let installed;
          while (true) {
            const candidate = path.join(current, "node_modules", name);
            if (fileSystem.existsSync(candidate)) {
              installed = fileSystem.realpathSync(candidate);
              break;
            }
            const parent = path.dirname(current);
            if (parent === current) break;
            current = parent;
          }
          if (installed !== path.join(root, byName.get(name).path)) continue;
        } else if (!matchesWorkspaceRange(specifier, byName.get(name).version)) continue;
        dependencies.get(workspace.name).add(name);
      }
    }
    for (const name of dependencies.get(workspace.name)) edges.push({ from: workspace.name, to: name });
  }
  const dependencyBuildEvents = new Map();
  for (const workspace of workspaces) {
    const declaration = workspace.manifest.poeCode?.build;
    if (declaration === undefined) continue;
    assert.ok(declaration && typeof declaration === "object" && !Array.isArray(declaration), `Invalid build declaration: ${workspace.name}`);
    assert.ok(Object.keys(declaration).every(key => key === "dependencies"), `Unsupported build declaration: ${workspace.name}`);
    const events = declaration.dependencies;
    assert.ok(events && typeof events === "object" && !Array.isArray(events), `Invalid dependency build events: ${workspace.name}`);
    const selected = new Map();
    for (const [name, event] of Object.entries(events)) {
      assert.ok(dependencies.get(workspace.name).has(name), `Dependency build event needs an admitted local edge: ${workspace.name} -> ${name}`);
      assert.ok(typeof event === "string" && (event === "build" || event.startsWith("build:") && event.length > 6
        && [...event.slice(6)].every(character => "abcdefghijklmnopqrstuvwxyz0123456789:-".includes(character))), `Invalid dependency build event: ${workspace.name} -> ${name}`);
      const target = byName.get(name);
      assert.ok(target.build !== null, `Dependency build event needs a normal build: ${name}`);
      for (const lifecycle of ["pre" + event, event, "post" + event]) {
        const script = target.manifest.scripts[lifecycle];
        assert.ok(lifecycle !== event && script === undefined || typeof script === "string" && script.trim().length > 0, `Invalid or missing ${lifecycle}: ${name}`);
      }
      selected.set(name, event);
    }
    dependencyBuildEvents.set(workspace.name, selected);
  }
  const pending = new Map(dependencies), completed = new Set(), layers = [];
  while (pending.size) {
    const layer = [...pending.keys()].filter(name => [...pending.get(name)].every(dependency => completed.has(dependency))).sort(compareNames);
    assert.ok(layer.length, `Workspace dependency cycle: ${[...pending.keys()].sort(compareNames).join(", ")}`);
    for (const name of layer) { pending.delete(name); completed.add(name); }
    layers.push(layer);
  }
  const stages = layers.flat().map(name => {
    const workspace = byName.get(name);
    assert.ok(workspace);
    return workspace;
  }).filter(workspace => workspace.build !== null);
  return { root, rootManifest, configuration, workspaces, edges, dependencyBuildEvents, layers, stages, manifestless, noBuild: workspaces.filter(workspace => workspace.build === null).map(workspace => ({ name: workspace.name, path: workspace.path, status: "NO_DECLARED_BUILD_NOT_A_PASS" })) };
}

function taskError(message, exitCode = 1) {
  const error = new Error(message);
  error.exitCode = exitCode;
  return error;
}

function validateEnvironment(environment) {
  assert.ok(environment.npm_execpath && path.isAbsolute(environment.npm_execpath), "Run this entrypoint through npm run build or npm test");
  for (const [name, value] of Object.entries(environment)) {
    if (["npm_config_ignore_scripts", "npm_config_if_present", "npm_config_include_workspace_root"].includes(name.toLowerCase())) {
      assert.ok(value === undefined || value === "false", 'Unsupported lifecycle or workspace option: ' + name);
    }
  }
}

function selectBuildStages(plan, roots) {
  const names = new Set(plan.workspaces.map(workspace => workspace.name));
  const selected = new Set(), requests = new Map();
  const visit = (name, event) => {
    assert.ok(names.has(name), 'Unknown literal workspace: ' + name);
    if (!requests.has(name)) requests.set(name, new Set());
    requests.get(name).add(event);
    if (selected.has(name)) return;
    selected.add(name);
    for (const edge of plan.edges) if (edge.from === name) visit(edge.to, plan.dependencyBuildEvents.get(name)?.get(edge.to) ?? "build");
  };
  for (const name of roots) visit(name, "build");
  const events = new Map();
  for (const name of [...selected].sort(compareNames)) {
    const requested = requests.get(name);
    // A declared normal build is the package owner's trusted full-build authority.
    if (requested.has("build")) events.set(name, "build");
    else {
      const custom = [...requested].sort(compareNames);
      assert.equal(custom.length, 1, `Conflicting dependency build events: ${name}: ${custom.join(", ")}`);
      events.set(name, custom[0]);
    }
  }
  return { stages: plan.stages.filter(stage => selected.has(stage.name)).map(stage => events.get(stage.name) === "build" ? stage : { ...stage, event: events.get(stage.name) }), noBuild: plan.noBuild.filter(stage => selected.has(stage.name)) };
}

export function affectedWorkspaceNames(plan, reference, files) {
  assert.ok(typeof reference === "string" && reference.length && !reference.startsWith("-") && !reference.includes("\0"), "Invalid affected reference");
  if (files === undefined) {
    const options = { cwd: plan.root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 };
    files = [...execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", reference, "--"], options).split("\0"),
      ...execFileSync("git", ["ls-files", "--others", "--exclude-standard", "-z"], options).split("\0")].filter(Boolean);
  }
  const selected = new Set();
  for (const file of files) {
    assert.ok(typeof file === "string" && !path.isAbsolute(file) && !file.split("/").includes(".."), "Invalid affected path");
    const owner = plan.workspaces.find(workspace => file.startsWith(workspace.path + "/"));
    if (!owner) return new Set(plan.workspaces.map(workspace => workspace.name));
    selected.add(owner.name);
  }
  let changed;
  do {
    changed = false;
    for (const edge of plan.edges) if (selected.has(edge.to) && !selected.has(edge.from)) {
      selected.add(edge.from); changed = true;
    }
  } while (changed);
  return selected;
}

const isTest = filename => ["test", "spec", "schema-test"].some(kind =>
  ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"].some(extension => filename.endsWith(`.${kind}.${extension}`)));

/** Undefined means shared or unknown inputs require the full maintained suite. */
export function affectedUnitWorkspaces(plan, changedFiles) {
  assert.ok(Array.isArray(changedFiles), "Changed files must be an array");
  const changed = new Set(), propagate = new Set();
  let root = false;
  for (const filename of changedFiles) {
    assert.ok(typeof filename === "string" && filename && !filename.startsWith("/") && !filename.includes("\0")
      && !filename.includes("\\") && !filename.split("/").some(part => part === ".." || part === "." || !part), "Invalid repository-relative changed path");
    for (const input of plan.configuration.globalDependencies ?? []) {
      if (typeof path.matchesGlob !== "function" || path.matchesGlob(filename, input)) return undefined;
    }
    for (const workspace of [{ name: ".", path: null, manifest: plan.rootManifest }, ...plan.workspaces]) {
      for (const task of ["build", "test:unit"]) {
        if (!workspace.manifest.scripts?.[task]) continue;
        const id = (workspace.path === null ? "//" : workspace.name) + "#" + task;
        const settings = { ...plan.configuration.tasks[task], ...plan.configuration.tasks[id] };
        for (const input of settings.inputs ?? []) {
          if (input.startsWith("../")) return undefined;
          if (!input.startsWith("$TURBO_ROOT$/")) continue;
          if (typeof path.matchesGlob !== "function") return undefined;
          if (path.matchesGlob(filename, input.slice("$TURBO_ROOT$/".length))) {
            if (workspace.path !== null) {
              changed.add(workspace.name);
              if (task === "build") propagate.add(workspace.name);
            }
            root = true;
          }
        }
      }
    }
    if (filename.startsWith("docs/")) {
      if (filename.endsWith(".md")) continue;
      return undefined;
    }
    if (filename === "README.md") continue;
    if (filename.startsWith("packages/")) {
      const workspace = plan.workspaces.find(candidate => filename === candidate.path + "/package.json" || filename.startsWith(candidate.path + "/"));
      if (!workspace) {
        if (plan.rootManifest.workspaces && !plan.rootManifest.workspaces.includes("packages/*")) continue;
        return undefined;
      }
      if (!isTest(filename) && filename.split("/").some(part => part === "tests" || part === "test")) return undefined;
      changed.add(workspace.name);
      if (!isTest(filename)) propagate.add(workspace.name);
      root = true;
    } else if (isTest(filename) && ["src/", "scripts/", "tests/"].some(prefix => filename.startsWith(prefix))) root = true;
    else return undefined;
  }
  const queue = [...propagate];
  for (let index = 0; index < queue.length; index++) {
    for (const edge of plan.edges) {
      if (edge.to !== queue[index]) continue;
      changed.add(edge.from);
      if (!propagate.has(edge.from)) { propagate.add(edge.from); queue.push(edge.from); }
    }
  }
  return [...(root ? ["."] : []), ...plan.workspaces.filter(workspace => changed.has(workspace.name) && workspace.manifest.scripts?.["test:unit"]).map(workspace => workspace.name)];
}

/** Compare tracked working-tree content to a commit and include new unignored files. */
export function changedFilesSince(root, reference, environment = process.env) {
  assert.ok(typeof reference === "string" && reference && !reference.startsWith("-") && !reference.includes("\0"), "Invalid change comparison reference");
  const options = { cwd: root, env: environment, encoding: "utf8", timeout: 10000, maxBuffer: 16 * 1024 * 1024 };
  const commit = execFileSync("git", ["rev-parse", "--verify", "--end-of-options", reference + "^{commit}"], options).trim();
  const tracked = execFileSync("git", ["diff", "--no-renames", "--name-only", "-z", commit, "--"], options);
  const untracked = execFileSync("git", ["ls-files", "--others", "--exclude-standard", "-z"], options);
  return [...new Set([...tracked.split("\0"), ...untracked.split("\0")].filter(Boolean))];
}

export function createWorkspaceTestPlan(rootDirectory, options = {}) {
  const { fileSystem = fs, excludeWorkspace, concurrency = 1, testArguments = [], ciGroup, workspaces, changedFiles, affected, affectedFiles, testFiles } = options;
  assert.ok(concurrency === 1 || concurrency === 4, "Unit concurrency must be 1 or 4");
  assert.ok(excludeWorkspace === undefined || excludeWorkspace === "@poe-platform/safe-bash", "Only the Node20 @poe-platform/safe-bash exclusion is supported");
  assert.ok(Array.isArray(testArguments) && testArguments.every(value => typeof value === "string" && !value.includes("\0")), "Invalid test arguments");
  assert.ok(ciGroup === undefined || ciGroup === "fresh" || ciGroup === "cached", "Invalid CI unit group");
  assert.ok(ciGroup === undefined || (!excludeWorkspace && !testArguments.length), "CI unit groups do not accept exclusions or test arguments");
  assert.ok(workspaces === undefined || Array.isArray(workspaces) && workspaces.length > 0 && workspaces.every(name => typeof name === "string"), "Unit selection needs exact workspace names");
  assert.ok(workspaces === undefined || ciGroup === undefined && excludeWorkspace === undefined, "Unit selections do not accept CI partitions or exclusions");
  assert.ok(changedFiles === undefined || workspaces === undefined && ciGroup === undefined && excludeWorkspace === undefined, "Change selection does not accept workspace selections, CI partitions or exclusions");
  const plan = createWorkspaceBuildPlan(rootDirectory, fileSystem);
  const selectedWorkspaces = changedFiles === undefined ? workspaces === undefined ? undefined : [...new Set(workspaces)] : affectedUnitWorkspaces(plan, changedFiles);
  assert.ok(testFiles === undefined || Array.isArray(testFiles) && testFiles.length > 0 && workspaces !== undefined && selectedWorkspaces.length === 1 && !testArguments.length, "Focused files require one exact workspace and no native test arguments");
  for (const filename of testFiles ?? []) assert.ok(typeof filename === "string" && filename && !path.isAbsolute(filename) && !filename.split("/").some(part => part === ".." || part === "." || !part) && !["*", "?", "[", "]", "{", "}", "\\", "\0"].some(value => filename.includes(value)), "Invalid exact test file");
  for (const name of selectedWorkspaces ?? []) {
    const selected = name === "." ? plan.rootManifest : plan.workspaces.find(workspace => workspace.name === name)?.manifest;
    assert.ok(selected, "Unknown literal workspace: " + name);
    assert.ok(selected.scripts?.["test:unit"], "No declared test:unit: " + name);
  }
  let cacheable;
  if (ciGroup !== undefined) {
    const policy = readManifest(path.join(plan.root, "scripts"), "ci-unit-cache.json", fileSystem);
    assert.ok(policy && Object.keys(policy).length === 1 && Array.isArray(policy.workspaces) && policy.workspaces.length, "Invalid CI cache policy");
    cacheable = new Set(policy.workspaces);
    assert.equal(cacheable.size, policy.workspaces.length, "Duplicate CI cache admission");
    for (const name of cacheable) {
      const workspace = plan.workspaces.find(candidate => candidate.name === name);
      const scripts = workspace?.manifest.scripts ?? {};
      const commands = ["", "--config vitest.config.ts "].flatMap(config => {
        const command = `cd ../.. && vitest run ${config}${workspace?.path}`;
        return [`${command}/src`, `${command}/src/`, command, `${command}/`];
      });
      assert.ok(name !== "@poe-platform/safe-bash" && workspace && commands.includes(scripts["test:unit"])
        && scripts["pretest:unit"] === undefined && scripts["posttest:unit"] === undefined, `Workspace is not cacheable: ${name}`);
    }
  }
  const names = new Set(plan.workspaces.map(workspace => workspace.name));
  if (excludeWorkspace) assert.ok(names.has(excludeWorkspace), "Excluded workspace is missing");
  const tasks = plan.configuration.tasks;
  for (const [name, task] of Object.entries(tasks)) {
    if (name !== "test:unit" && !name.endsWith("#test:unit")) continue;
    assert.ok(name === "test:unit" || name === "//#test:unit" || names.has(name.slice(0, -10)), 'Unknown unit task override: ' + name);
    assert.ok(task && typeof task === "object" && !Array.isArray(task));
    assert.ok(Object.keys(task).every(key => ["dependsOn", "inputs", "outputs", "cache"].includes(key)), 'Unsupported unit task configuration: ' + name);
    for (const field of ["dependsOn", "inputs", "outputs"]) {
      if (task[field] !== undefined) assert.ok(Array.isArray(task[field]) && task[field].every(value => typeof value === "string"), 'Invalid unit ' + field);
    }
    if (task.dependsOn !== undefined) {
      assert.ok(task.dependsOn.every(value => value === "build" || value === "^build"
        || (value.endsWith("#build") && names.has(value.slice(0, -6)))), 'Unsupported unit dependencies: ' + name);
      assert.equal(new Set(task.dependsOn).size, task.dependsOn.length, "Duplicate unit dependencies");
    }
    if (task.cache !== undefined) assert.equal(typeof task.cache, "boolean");
  }
  const affectedNames = affected === undefined ? undefined : affectedWorkspaceNames(plan, affected, affectedFiles);
  assert.ok(affected === undefined || ciGroup === undefined, "Affected selection does not accept CI groups");
  const candidates = [{ name: plan.rootManifest.name, path: null, manifest: plan.rootManifest }, ...plan.workspaces];
  const testStages = [], noTest = [], buildRoots = new Set();
  for (const workspace of candidates) {
    const scripts = workspace.manifest.scripts ?? {};
    assert.ok(scripts && typeof scripts === "object" && !Array.isArray(scripts));
    for (const event of ["pretest:unit", "test:unit", "posttest:unit"]) {
      if (scripts[event] !== undefined) assert.ok(typeof scripts[event] === "string" && scripts[event].trim().length > 0, 'Invalid ' + event + ': ' + workspace.name);
    }
    if (workspace.path === null) assert.ok(scripts["test:unit"], "Root test:unit is required");
    if (!scripts["test:unit"]) { noTest.push({ name: workspace.name, path: workspace.path, status: "NO_DECLARED_TEST_NOT_A_PASS" }); continue; }
    const id = workspace.path === null ? "//#test:unit" : workspace.name + "#test:unit";
    const settings = { ...tasks["test:unit"], ...tasks[id] };
    if (workspace.path === null) assert.ok(!settings.dependsOn?.length, "Root test build dependencies are unsupported");
    if (affectedNames && workspace.path !== null && !affectedNames.has(workspace.name)) continue;
    if (selectedWorkspaces && !selectedWorkspaces.includes(workspace.path === null ? "." : workspace.name)) continue;
    if (workspace.name === excludeWorkspace && workspace.path !== null) continue;
    if (ciGroup !== undefined && (workspace.name === "@poe-platform/safe-bash" || cacheable.has(workspace.name) !== (ciGroup === "cached"))) continue;
    testStages.push({ id, name: workspace.name, path: workspace.path, event: "test:unit" });
    if (ciGroup === undefined) {
      for (const dependency of settings.dependsOn ?? []) {
        if (dependency === "build") buildRoots.add(workspace.name);
        else if (dependency.endsWith("#build")) buildRoots.add(dependency.slice(0, -6));
        else for (const edge of plan.edges) if (edge.from === workspace.name) buildRoots.add(edge.to);
      }
    }
  }
  const selected = selectBuildStages(plan, buildRoots);
  return { ...plan, buildStages: selected.stages, buildNoBuild: selected.noBuild, testStages, noTest, concurrency, testArguments, excludeWorkspace, ...(testFiles === undefined ? {} : { testFiles: [...new Set(testFiles)] }), ...(affected === undefined ? {} : { affected }), ...(ciGroup === undefined ? {} : { ciGroup }), ...(selectedWorkspaces === undefined ? {} : { selectedWorkspaces }) };
}

function taskEnvironment(environment, stage, unitMode) {
  const selected = { ...environment };
  if (unitMode && !(stage.path !== null && stage.name === "@poe-platform/safe-bash" && stage.event === "test:unit")) {
    for (const name of ["SAFE_BASH_TEST_RG", "SAFEJS_LOCAL_ROOT", "S3_HTTP_EXPORTS_REVISION", "FULL_GATE_ROOT", "SAFE_BASH_TEST_SHARD", "SAFE_BASH_TEST_CONCURRENCY"]) delete selected[name];
    if (stage.event === "test:unit" && process.allowedNodeEnvironmentFlags.has("--test-concurrency") && !selected.NODE_OPTIONS?.includes("--test-concurrency")) {
      selected.NODE_OPTIONS = selected.NODE_OPTIONS ? `${selected.NODE_OPTIONS} --test-concurrency=1` : "--test-concurrency=1";
    }
  }
  return selected;
}

async function executeStages(plan, { environment, spawn, host, concurrency = 1, unitMode = false, testArguments = [], dependencyOrder = false, taskCache }) {
  assert.equal(host.platform === "win32", false, "Workspace process-group cleanup currently supports POSIX hosts");
  const active = new Set(), registered = [], failures = [];
  const remember = (context, error) => { context?.errors.push(error); failures.push(error); };
  let interrupted, failed = false, completed = 0;
  const pending = new Set(plan.stages);
  const selectedNames = new Set(plan.stages.map(stage => stage.name));
  const finished = new Set(), waiting = new Set(), inFlight = new Set();
  const prerequisites = new Map();
  if (dependencyOrder) {
    const edges = new Map();
    for (const edge of plan.edges) {
      if (!edges.has(edge.from)) edges.set(edge.from, []);
      edges.get(edge.from).push(edge.to);
    }
    for (const stage of plan.stages) {
      const required = new Set(), visited = new Set();
      const visit = name => {
        if (visited.has(name)) return;
        visited.add(name);
        for (const dependency of edges.get(name) ?? []) {
          if (selectedNames.has(dependency)) required.add(dependency);
          visit(dependency);
        }
      };
      visit(stage.name);
      prerequisites.set(stage.name, required);
    }
  }
  const notifyReady = () => {
    for (const resolve of waiting) resolve();
    waiting.clear();
  };
  const signal = (pid, value) => {
    try { host.kill(-pid, value); } catch (error) { if (error?.code !== "ESRCH") throw error; }
  };
  const terminate = (context, value) => {
    if (!context.child?.pid || context.stopped || context.exited) return;
    context.stopped = true;
    context.forceTimer = setTimeout(() => {
      try { signal(context.child.pid, "SIGKILL"); } catch (error) { remember(context, error); }
    }, 2000);
    try { signal(context.child.pid, value); } catch (error) { remember(context, error); }
  };
  const failure = () => {
    failed = true;
    if (unitMode || concurrency > 1) for (const owned of active) terminate(owned, "SIGTERM");
  };
  const stop = value => {
    if (!interrupted) {
      interrupted = value;
      if (!failed) failures.push(taskError('Build or unit execution interrupted by ' + value));
      failed = true;
    }
    for (const context of active) terminate(context, value);
  };
  const handlers = new Map(["SIGINT", "SIGTERM"].map(value => [value, () => stop(value)]));
  const run = async stage => {
    const startedAt = performance.now();
    if (taskCache?.restore(stage)) {
      completed++;
      return;
    }
    const context = { stage, child: undefined, stopped: false, errors: [], forceTimer: undefined };
    active.add(context);
    const event = stage.event ?? "build";
    const selection = stage.path === null ? ["--workspaces=false"] : ['--workspace=' + stage.path, "--include-workspace-root=false"];
    const args = [environment.npm_execpath, "--prefix", plan.root, "run", event, ...selection, "--if-present=false"];
    const forwardedArguments = event === "test:unit" ? testArguments : stage.testArguments ?? [];
    if (forwardedArguments.length) args.push("--", ...forwardedArguments);
    let resolveClose;
    const closed = new Promise(resolve => { resolveClose = resolve; });
    const onError = error => { remember(context, error); failure(); };
    const onClose = (code, receivedSignal) => {
      context.exited = true;
      if (!context.errors.length && !context.stopped && (code !== 0 || receivedSignal)) {
        remember(context, taskError('Workspace ' + event + ' failed: ' + stage.name + ' (' + (receivedSignal ?? code) + ')', code > 0 ? code : 1));
        failure();
      }
      resolveClose({ code, signal: receivedSignal });
    };
    const observers = [["close", onClose], ["error", onError]];
    try {
      try {
        context.child = spawn(host.execPath, args, { cwd: plan.root, env: taskEnvironment(environment, { ...stage, event }, unitMode), stdio: "inherit", detached: true });
      } catch (error) {
        remember(context, error); failure(); return;
      }
      const started = context.child;
      try {
        for (const [eventName, observer] of observers) started.once(eventName, observer);
      } catch (error) {
        remember(context, error);
        for (const [eventName, observer] of observers) {
          EventEmitter.prototype.removeListener.call(started, eventName, observer);
          EventEmitter.prototype.on.call(started, eventName, observer);
        }
        failure();
        terminate(context, "SIGTERM");
      }
      if (interrupted || (failed && (unitMode || concurrency > 1))) terminate(context, "SIGTERM");
      await closed;
      clearTimeout(context.forceTimer);
      context.forceTimer = undefined;
      for (const [eventName, observer] of observers) {
        try { EventEmitter.prototype.removeListener.call(started, eventName, observer); } catch (error) { remember(context, error); failure(); }
      }
      if (started.pid) {
        let groupAbsent = false;
        const exists = async () => {
          if (groupAbsent) return false;
          for (let attempt = 0; ; attempt++) {
            try { host.kill(-started.pid, 0); return true; } catch (error) {
              if (error?.code === "ESRCH") { groupAbsent = true; return false; }
              if (error?.code === "EPERM" && attempt < 40) {
                await new Promise(resolve => setTimeout(resolve, 25));
                continue;
              }
              if (error?.code === "EPERM") process.stderr.write(`Workspace group inspection refused for ${stage.name}: parent PID ${process.pid}, child PID ${started.pid}, process group ${started.pid}\n`);
              throw error;
            }
          }
        };
        try {
          for (const value of ["SIGTERM", "SIGKILL"]) {
            if (!await exists()) break;
            signal(started.pid, value);
            for (let attempt = 0; attempt < 40 && await exists(); attempt++) await new Promise(resolve => setTimeout(resolve, 25));
          }
          assert.ok(!await exists(), "Workspace process group did not exit");
        } catch (error) { remember(context, error); failure(); }
      }
      if (!context.errors.length && !context.stopped) {
        taskCache?.save(stage, Math.round(performance.now() - startedAt));
        completed++;
      }
    } finally {
      clearTimeout(context.forceTimer);
      active.delete(context);
    }
  };
  const work = async () => {
    while (!failed && pending.size) {
      const stage = [...pending].find(candidate =>
        [...(prerequisites.get(candidate.name) ?? [])].every(name => finished.has(name)));
      if (!stage) {
        assert.ok(inFlight.size, "Workspace dependencies cannot make progress");
        await new Promise(resolve => waiting.add(resolve));
        continue;
      }
      pending.delete(stage);
      inFlight.add(stage);
      try {
        await run(stage);
        if (!failed) finished.add(stage.name);
      } finally {
        inFlight.delete(stage);
        notifyReady();
      }
    }
  };
  try {
    for (const [value, handler] of handlers) { registered.push(value); host.on(value, handler); }
    const workers = Array.from({ length: concurrency }, () => work().catch(error => {
      failures.push(error); failed = true;
      for (const context of active) terminate(context, "SIGTERM");
      notifyReady();
    }));
    await Promise.all(workers);
  } catch (error) { failures.push(error); failed = true; }
  for (const value of registered.reverse()) {
    try { host.off(value, handlers.get(value)); } catch (error) { failures.push(error); }
  }
  throwFailures(failures, "Workspace execution and cleanup failed");
  assert.equal(completed, plan.stages.length, "Incomplete workspace execution");
  return completed;
}

export async function buildWorkspaces(rootDirectory, options = {}) {
  // Keep the Rust/Wasm and playground builds from competing for CI memory.
  const { environment = process.env, spawn = spawnChild, host = process, fileSystem = fs, workspace, concurrency = environment.CI ? 1 : 2, cache, cacheStore, cacheFiles, affected, affectedFiles } = options;
  assert.ok(concurrency === 1 || concurrency === 2, "Build concurrency must be 1 or 2");
  validateEnvironment(environment);
  const plan = createWorkspaceBuildPlan(rootDirectory, fileSystem);
  assert.ok(workspace === undefined || affected === undefined, "Select a workspace or affected reference");
  const selected = { ...plan, ...selectBuildStages(plan, affected === undefined ? (workspace === undefined ? plan.workspaces.map(stage => stage.name) : [workspace]) : affectedWorkspaceNames(plan, affected, affectedFiles)) };
  const caching = cache !== false && environment.TURBO_FORCE !== "true" && (cacheStore || (spawn === spawnChild && fileSystem === fs));
  let buildCache;
  if (caching && selected.stages.some(stage => stage.manifest.scripts.build.split(" ").includes("tsc") || stage.manifest.scripts.build.includes("cargo.mjs build") || stage.manifest.scripts.build === "node scripts/build.mjs")) {
    const { prepareBuildCache } = await import("./check-cache.mjs");
    buildCache = prepareBuildCache(plan, selected.stages, { cacheStore, cacheFiles, environment, fileSystem });
  }
  const started = performance.now();
  let completed;
  try {
    completed = await executeStages(selected, { environment: { ...environment, POE_CHECK_CACHE: caching ? "1" : "0" }, spawn, host, concurrency, dependencyOrder: true, taskCache: buildCache });
  } finally {
    buildCache?.flush();
  }
  return { workspaces: plan.workspaces.length, builds: completed, edges: plan.edges.length, layers: plan.layers.length, noBuild: selected.noBuild, manifestless: plan.manifestless,
    ...(buildCache ? { cache: "SHARED", ...buildCache.stats, executionMs: Math.round(performance.now() - started) } : {}) };
}

function unitChildEnvironment(rootDirectory, environment) {
  const childEnvironment = { ...environment };
  const gitPath = environment.PATH ?? process.env.PATH;
  let localGitVariables = gitLocalVariablesByPath.get(gitPath);
  if (!localGitVariables) localGitVariables = execFileSync("git", ["rev-parse", "--local-env-vars"], {
    cwd: path.resolve(rootDirectory),
    env: { PATH: gitPath, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
    encoding: "utf8", timeout: 10000, maxBuffer: 65536
  }).trim().split("\n");
  assert.ok(localGitVariables.every(name => name.startsWith("GIT_") && [...name].every(character => "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_".includes(character))), "Invalid Git local environment names");
  gitLocalVariablesByPath.set(gitPath, localGitVariables);
  for (const name of localGitVariables) delete childEnvironment[name];
  return childEnvironment;
}

const priorityUnitWorkspaces = new Map([
  ["@poe-code/safe-js", 1], ["safe-bash-docx-engine", 2], ["safe-bash-command-ssconvert", 3],
  ["safe-bash-command-pandoc", 4], ["xlsx", 5], ["safe-bash-pptx-engine", 6], ["@poe-code/safe-playwright-cloudflare", 7]
]);

export async function testWorkspaces(rootDirectory, options = {}) {
  const { environment = process.env, spawn = spawnChild, host = process, fileSystem = fs, excludeWorkspace, concurrency = 1, testArguments = [], ciGroup, cache, cacheStore, cacheFiles, affected, affectedFiles, workspaces, changedSince, dryRun = false, testFiles } = options;
  validateEnvironment(environment);
  let childEnvironment = changedSince === undefined ? null : unitChildEnvironment(rootDirectory, environment);
  const changedFiles = changedSince === undefined ? undefined : changedFilesSince(path.resolve(rootDirectory), changedSince, childEnvironment);
  const plan = createWorkspaceTestPlan(rootDirectory, { fileSystem, excludeWorkspace, concurrency, testArguments, ciGroup, workspaces, changedFiles, affected, affectedFiles, testFiles });
  childEnvironment ??= unitChildEnvironment(rootDirectory, environment);
  let testStages = plan.testStages;
  if (plan.rootManifest.scripts["test:unit:shared"]) {
    const { sharedVitestStages } = await import("./test-vitest-workspaces.mjs");
    testStages = sharedVitestStages(plan, fileSystem);
  }
  if (concurrency > 1) {
    testStages = [...testStages].sort((a, b) =>
      (a.event === "test:unit:shared" ? 0 : priorityUnitWorkspaces.get(a.name) ?? 99) -
      (b.event === "test:unit:shared" ? 0 : priorityUnitWorkspaces.get(b.name) ?? 99)
    );
  }
  assert.ok(testFiles === undefined || testStages.length === 1 && testStages[0].event === "test:unit:shared", "Focused files require the maintained hook-free shared Vitest route");
  if (testFiles !== undefined) {
    const phase = testStages[0].phases[0];
    for (const filename of plan.testFiles) {
      const absolute = path.join(plan.root, filename), metadata = fileSystem.lstatSync(absolute);
      assert.ok(metadata.isFile() && !metadata.isSymbolicLink(), "Not a regular exact test file: " + filename);
      assert.ok(phase.path === null || phase.selectors.some(selector => filename === selector || filename.startsWith(selector.endsWith("/") ? selector : selector + "/")), "Test file is outside selected unit ownership: " + filename);
    }
  }
  if (dryRun) return { dryRun: true, plannedTests: plan.testStages.length, plannedBuilds: plan.buildStages.length, testStages: plan.testStages, buildStages: plan.buildStages.map(stage => ({ name: stage.name, path: stage.path, event: stage.event ?? "build" })), ...(plan.selectedWorkspaces === undefined ? {} : { selectedWorkspaces: plan.selectedWorkspaces }), ...(testFiles === undefined ? {} : { testFiles: plan.testFiles }) };
  const caching = cache !== false && environment.TURBO_FORCE !== "true" && (cacheStore || (spawn === spawnChild && fileSystem === fs));
  childEnvironment.POE_CHECK_CACHE = caching ? "1" : "0";
  let buildStages = plan.buildStages;
  if (environment.POE_SAFE_BASH_VERIFIED_BUILD_REUSE !== undefined) {
    const { prepareSafeBashUnitBuild } = await import("./prepare-safe-bash-unit-build.mjs");
    prepareSafeBashUnitBuild(plan.root, { environment: childEnvironment });
    buildStages = [];
  }
  let buildCache;
  if (caching && buildStages.some(stage => stage.manifest.scripts.build.split(" ").includes("tsc") || stage.manifest.scripts.build.includes("cargo.mjs build"))) {
    const { prepareBuildCache } = await import("./check-cache.mjs");
    buildCache = prepareBuildCache(plan, buildStages, { cacheStore, cacheFiles, environment: childEnvironment, fileSystem });
  }
  const started = performance.now();
  let builds;
  try {
    builds = await executeStages({ ...plan, stages: buildStages }, { environment: childEnvironment, spawn, host, unitMode: true, concurrency: Math.min(concurrency, 2), dependencyOrder: true, taskCache: buildCache });
  } finally {
    buildCache?.flush();
  }
  let unitCache;
  if (caching && testStages.some(stage => stage.path !== null && stage.event === "test:unit")) {
    const { prepareNativeUnitCache } = await import("./check-cache.mjs");
    unitCache = prepareNativeUnitCache(plan, testStages, { cacheStore, cacheFiles, environment: childEnvironment, fileSystem });
  }
  try {
    await executeStages({ ...plan, stages: testStages }, { environment: childEnvironment, spawn, host, unitMode: true, concurrency, testArguments, taskCache: unitCache });
  } finally {
    unitCache?.flush();
  }
  return { workspaces: plan.workspaces.length, builds, tests: plan.testStages.length, concurrency, cache: caching ? "SHARED" : "UNCACHED", ...(unitCache ? unitCache.stats : {}), excluded: excludeWorkspace ? [excludeWorkspace] : [], noTest: plan.noTest, noBuild: plan.buildNoBuild, manifestless: plan.manifestless, ...(testFiles === undefined ? {} : { testFiles: plan.testFiles }), ...(plan.selectedWorkspaces === undefined ? {} : { selectedWorkspaces: plan.selectedWorkspaces }),
    ...(buildCache ? { ...buildCache.stats, executionMs: Math.round(performance.now() - started) } : {}) };
}

export function parseWorkspaceArguments(args) {
  if (!args.length) return { mode: "build" };
  if (args[0] !== "--test-unit") {
    const result = { mode: "build" };
    for (const argument of args) {
      if (argument === "--no-cache") {
        assert.ok(result.cache === undefined, "Duplicate cache option");
        result.cache = false;
      } else if (argument.startsWith("--affected=")) {
        assert.ok(result.affected === undefined, "Duplicate affected option");
        result.affected = argument.slice("--affected=".length);
        affectedWorkspaceNames({ workspaces: [], edges: [] }, result.affected, []);
      } else if (argument.startsWith("--concurrency=")) {
        assert.ok(!Object.hasOwn(result, "concurrency"), "Duplicate build concurrency");
        const value = argument.slice("--concurrency=".length);
        assert.ok(value === "1" || value === "2", "Build concurrency must be 1 or 2");
        result.concurrency = Number(value);
      } else {
        assert.ok(argument.startsWith("--workspace=") && !Object.hasOwn(result, "workspace"), "Unsupported build argument");
        const workspace = argument.slice(12);
        assert.ok(workspace && !["*", "?", "[", "]", "{", "}", "\\", "\0", ".."].some(value => workspace.includes(value)), "Invalid literal workspace selector");
        result.workspace = workspace;
      }
    }
    assert.ok(result.workspace === undefined || result.affected === undefined, "Select a workspace or affected reference");
    return result;
  }
  const result = { mode: "test-unit", concurrency: 1, excludeWorkspace: undefined, testArguments: [] };
  const seen = new Set();
  for (let index = 1; index < args.length; index++) {
    const argument = args[index];
    if (argument === "--") { result.testArguments.push(...args.slice(index + 1)); break; }
    const equals = argument.indexOf("=");
    const name = equals < 0 ? argument : argument.slice(0, equals);
    if (name === "--no-cache") {
      assert.ok(equals < 0 && !seen.has(name), "Invalid or duplicate cache option");
      seen.add(name); result.cache = false;
    } else if (name === "--affected") {
      assert.ok(equals >= 0 && !seen.has(name), "Invalid or duplicate affected option");
      seen.add(name); result.affected = argument.slice(equals + 1);
      affectedWorkspaceNames({ workspaces: [], edges: [] }, result.affected, []);
    } else if (name === "--test-file") {
      const filename = equals < 0 ? undefined : argument.slice(equals + 1);
      assert.ok(filename && !path.isAbsolute(filename) && !filename.split("/").some(part => part === ".." || part === "." || !part) && !["*", "?", "[", "]", "{", "}", "\\", "\0"].some(value => filename.includes(value)), "Invalid exact test file");
      (result.testFiles ??= []).push(filename);
    } else if (name === "--dry-run") {
      assert.ok(equals < 0 && !seen.has(name), "Invalid or duplicate dry-run option"); seen.add(name);
      result.dryRun = true;
    } else if (name === "--changed-since") {
      assert.ok(!seen.has(name), "Duplicate runner option"); seen.add(name);
      const reference = equals < 0 ? undefined : argument.slice(equals + 1);
      assert.ok(reference && !reference.startsWith("-") && !reference.includes("\0"), "Invalid change comparison reference");
      result.changedSince = reference;
    } else if (name === "--workspace") {
      const workspace = equals < 0 ? undefined : argument.slice(equals + 1);
      assert.ok(workspace && (workspace === "." || !["*", "?", "[", "]", "{", "}", "\\", "\0", ".."].some(value => workspace.includes(value))), "Invalid literal workspace selector");
      (result.workspaces ??= []).push(workspace);
    } else if (name === "--concurrency" || name === "--exclude-workspace" || name === "--ci-group") {
      assert.ok(!seen.has(name), "Duplicate runner option"); seen.add(name);
      const value = equals < 0 ? undefined : argument.slice(equals + 1);
      if (name === "--concurrency") { assert.ok(value === "1" || value === "4", "Unit concurrency must be 1 or 4"); result.concurrency = Number(value); }
      else if (name === "--ci-group") { assert.ok(value === "fresh" || value === "cached", "Invalid CI unit group"); result.ciGroup = value; }
      else { assert.equal(value, "@poe-platform/safe-bash", "Only the Node20 @poe-platform/safe-bash exclusion is supported"); result.excludeWorkspace = value; }
    } else {
      assert.ok(name !== "--test-unit", "Unsupported unit runner option");
      result.testArguments.push(...args.slice(index)); break;
    }
  }
  assert.ok(result.affected === undefined || result.ciGroup === undefined, "Affected selection does not accept CI groups");
  assert.ok(result.ciGroup === undefined || (!result.excludeWorkspace && !result.testArguments.length), "CI unit groups do not accept exclusions or test arguments");
  assert.ok(result.workspaces === undefined || result.ciGroup === undefined && result.excludeWorkspace === undefined, "Unit selections do not accept CI partitions or exclusions");
  assert.ok(result.changedSince === undefined || result.workspaces === undefined && result.ciGroup === undefined && result.excludeWorkspace === undefined, "Change selection does not accept workspace selections, CI partitions or exclusions");
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseWorkspaceArguments(process.argv.slice(2));
    const root = fileURLToPath(new URL("../", import.meta.url));
    console.log(JSON.stringify(await (options.mode === "test-unit" ? testWorkspaces(root, options) : buildWorkspaces(root, options))));
  } catch (error) {
    console.error(error);
    process.exitCode = Number.isInteger(error?.exitCode) && error.exitCode > 0 ? error.exitCode : 1;
  }
}
