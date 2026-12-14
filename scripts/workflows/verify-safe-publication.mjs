import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { parse as parseJsonc } from "jsonc-parser";
import semver from "semver";

const registry = "https://registry.npmjs.org";
const repository = "https://github.com/poe-platform/poe-code";
const provenanceType = "https://slsa.dev/provenance/v1";

function registryUrl(value) {
  const url = new URL(value);
  if (url.origin !== registry || url.username || url.password || url.hash) throw new Error("Invalid public registry URL");
  return value;
}

export async function readRegistry(url, { maxBytes, signal = undefined, onChunk = undefined }, fetch = globalThis.fetch) {
  registryUrl(url);
  const requestSignal = AbortSignal.any([AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]);
  requestSignal.throwIfAborted();
  const response = await fetch(url, { redirect: "error", signal: requestSignal, headers: { "cache-control": "no-cache" } });
  try {
    if (response.status !== 200) throw Object.assign(new Error(`${url}: HTTP ${response.status}`), { status: response.status });
    if (!response.body) throw new Error(`${url}: missing response body`);
    const length = response.headers.get("content-length");
    if (length !== null && (!Number.isSafeInteger(Number(length)) || Number(length) < 0 || Number(length) > maxBytes)) {
      throw new Error(`${url}: response exceeds ${maxBytes} bytes or has invalid length`);
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      requestSignal.throwIfAborted();
      size += chunk.byteLength;
      if (size > maxBytes) throw new Error(`${url}: response exceeds ${maxBytes} bytes`);
      if (onChunk) onChunk(chunk);
      else chunks.push(chunk);
    }
    requestSignal.throwIfAborted();
    return onChunk ? size : Buffer.concat(chunks);
  } finally {
    await response.body?.cancel().catch(() => {});
  }
}

export function runCommand(command, args, options) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { ...options, maxBuffer: 1_048_576, killSignal: "SIGKILL" }, (error, stdout) => {
      if (error) reject(Object.assign(error, { stdout }));
      else resolve(stdout);
    });
  });
}

function metadataIdentity(metadata, name, version) {
  if (metadata.name !== name || metadata.version !== version || metadata.repository?.url !== `git+${repository}.git` || metadata.repository?.directory !== (name === "poe-code" ? undefined : `packages/${name.split("/").at(-1)}`)) {
    throw new Error(`${name}@${version}: incorrect metadata identity`);
  }
  const integrity = metadata.dist?.integrity;
  const encoded = typeof integrity === "string" && integrity.startsWith("sha512-") ? integrity.slice(7) : "";
  const digest = Buffer.from(encoded, "base64");
  if (digest.length !== 64 || digest.toString("base64") !== encoded) throw new Error(`${name}: invalid sha512 integrity`);
  return {
    name, version, integrity,
    tarball: registryUrl(metadata.dist.tarball),
    attestations: registryUrl(metadata.dist.attestations?.url)
  };
}

function validateRelease(version, source) {
  const versionParts = typeof version === "string" ? version.split(".") : [];
  if (versionParts.length !== 3 || versionParts.some(part => !Number.isSafeInteger(Number(part)) || Number(part) < 0 || String(Number(part)) !== part)) throw new Error("An exact stable version is required");
  if (typeof source !== "string" || source.length !== 40 || [...source].some(character => !"0123456789abcdef".includes(character))) throw new Error("An exact source commit is required");
}

function verifySource(attestations, identity, source, sourceRef, workflowPath) {
  const envelope = attestations.attestations?.find(attestation => attestation.predicateType === provenanceType)?.bundle?.dsseEnvelope;
  if (envelope?.payloadType !== "application/vnd.in-toto+json" || typeof envelope.payload !== "string") throw new Error(`${identity.name}: missing provenance`);
  const statement = JSON.parse(Buffer.from(envelope.payload, "base64").toString("utf8"));
  const definition = statement.predicate?.buildDefinition;
  const workflow = definition?.externalParameters?.workflow;
  const subject = statement.subject;
  const digest = Buffer.from(identity.integrity.slice(7), "base64").toString("hex");
  if (statement.predicateType !== provenanceType ||
      subject?.length !== 1 || subject[0].name !== `pkg:npm/${identity.name.replace("@", "%40")}@${identity.version}` || subject[0].digest?.sha512 !== digest ||
      workflow?.repository !== repository || workflow.path !== workflowPath || workflow.ref !== sourceRef ||
      !definition.resolvedDependencies?.some(dependency => dependency.uri === `git+${repository}@${sourceRef}` && dependency.digest?.gitCommit === source)) {
    throw new Error(`${identity.name}@${identity.version}: provenance does not match archive and source ${source}`);
  }
}

async function readInstalledJson(files, filename) {
  const stat = await files.stat(filename);
  if (!stat.isFile() || stat.size > 8_388_608) throw new Error(`${filename}: invalid installed identity file`);
  return JSON.parse(await files.readFile(filename, "utf8"));
}

export async function verifyCloudflareArtifacts(files, root) {
  const manifest = await readInstalledJson(files, path.join(root, "package.json"));
  const entry = manifest.exports?.["./playwright/cloudflare"];
  const provider = "@cloudflare/playwright";
  const providerVersion = manifest.peerDependencies?.[provider];
  if (!entry?.import || !entry?.types || !providerVersion ||
      manifest.peerDependenciesMeta?.[provider]?.optional !== true || manifest.dependencies?.[provider]) {
    throw new Error("Missing optional Cloudflare adapter export or provider contract");
  }
  async function text(relative) {
    if (typeof relative !== "string") throw new Error("Invalid Cloudflare asset path");
    const filename = path.resolve(root, relative);
    if (!filename.startsWith(`${root}${path.sep}`)) throw new Error("Cloudflare asset escapes installed package");
    const stat = await files.lstat(filename);
    if (!stat.isFile() || stat.size > 8_388_608) throw new Error(`${filename}: invalid Cloudflare asset`);
    return files.readFile(filename, "utf8");
  }
  const adapterRoot = "dist/node_modules/@poe-code/safe-playwright-cloudflare";
  const adapter = JSON.parse(await text(path.join(adapterRoot, "package.json"))).exports?.["."];
  if (!adapter?.import || !adapter?.types) throw new Error("Missing bundled Cloudflare adapter exports");
  const directory = path.join(adapterRoot, path.dirname(adapter.import));
  const guest = path.join(directory, "browser-run-code-guest.generated.js");
  // The generated module contains compressed bytes; its loader is exercised below.
  await text(guest);
  const assets = [
    [entry.import, "@poe-code/safe-playwright-cloudflare"],
    [entry.types, "@poe-code/safe-playwright-cloudflare"],
    [path.join(adapterRoot, adapter.import), "createCloudflarePlaywrightAdapter"],
    [path.join(adapterRoot, adapter.types), "createCloudflarePlaywrightAdapter"],
    [path.join(directory, "browser-codegen.generated.js"), `${provider}@${providerVersion}`],
    [path.join(adapterRoot, "third-party/playwright/LICENSE"), "Apache License"],
    [path.join(adapterRoot, "third-party/playwright/NOTICE"), "Microsoft Corporation"],
  ];
  for (const [filename, marker] of assets) {
    if (!(await text(filename)).includes(marker)) throw new Error(`${filename}: missing Cloudflare asset contract ${marker}`);
  }
  return path.resolve(root, guest);
}

function isPrivateSafeBashPackage(name) {
  const version = name.indexOf("@", 1);
  const leaf = (version === -1 ? name : name.slice(0, version)).split("/").at(-1);
  return leaf === "safe-bash-contracts" || leaf.startsWith("safe-bash-command-") ||
    (leaf.startsWith("safe-bash-") && leaf.endsWith("-engine"));
}

export async function verifyInstalledDependencySources(files, consumer, installer, localPackage) {
  let lock;
  if (installer === "npm") {
    lock = await readInstalledJson(files, path.join(consumer, "package-lock.json"));
  } else {
    const errors = [];
    lock = parseJsonc(await files.readFile(path.join(consumer, "bun.lock"), "utf8"), errors, { allowTrailingComma: true });
    if (errors.length || lock?.lockfileVersion !== 2 || !lock.packages || !lock.workspaces?.[""]) {
      throw new Error("Invalid Bun dependency lock");
    }
  }
  for (const [location, entry] of Object.entries(lock.packages ?? {})) {
    const name = installer === "npm" ? entry.name : entry[0];
    if (isPrivateSafeBashPackage(location.split("/").at(-1)) || typeof name === "string" && isPrivateSafeBashPackage(name)) {
      throw new Error(`Private safe-bash installation: ${location}`);
    }
  }
  const localLocation = localPackage && (installer === "npm" ? `node_modules/${localPackage}` : localPackage);
  if (localPackage) {
    const manifest = await readInstalledJson(files, path.join(consumer, "package.json"));
    const specifier = manifest.dependencies?.[localPackage];
    const entry = lock.packages?.[localLocation];
    const resolved = installer === "npm" ? (entry?.resolved?.startsWith("file:") ? entry.resolved.slice(5) : undefined) :
      entry?.[0]?.startsWith(`${localPackage}@`) ? entry[0].slice(localPackage.length + 1) : undefined;
    if (typeof specifier !== "string" || !specifier.startsWith("file:") || entry?.link ||
        typeof resolved !== "string" ||
        path.resolve(consumer, resolved) !== path.resolve(consumer, specifier.slice(5))) {
      throw new Error(`Incorrect installed tarball: ${localPackage}`);
    }
  }
  for (const [location, entry] of Object.entries(lock.packages ?? {})) {
    if (!location || location === localLocation) continue;
    try {
      if (installer === "npm") {
        if (entry.link) throw new Error("Linked dependency");
        if (entry.inBundle === true && entry.resolved === undefined) continue;
        registryUrl(entry.resolved);
      } else {
        if (!Array.isArray(entry) || typeof entry[0] !== "string") throw new Error("Invalid Bun package");
        const separator = entry[0].indexOf("@", 1);
        if (separator < 1) throw new Error("Missing Bun package identity");
        const name = entry[0].slice(0, separator);
        const specifier = entry[0].slice(separator + 1);
        if (entry.length === 4 && typeof entry[1] === "string" && !specifier.includes(":")) {
          registryUrl(entry[1] || `${registry}/${name}/-/${name.split("/").at(-1)}-${specifier}.tgz`);
        } else if (entry.length === 3) {
          registryUrl(specifier);
        } else {
          throw new Error("Non-registry Bun package");
        }
      }
    } catch {
      throw new Error(`Non-public npm dependency: ${location}`);
    }
  }
  return lock;
}

async function verifyInstalled(files, consumer, identities, installer) {
  const lock = await verifyInstalledDependencySources(files, consumer, installer);
  for (const identity of identities) {
    const packagePath = path.join(consumer, "node_modules", identity.name);
    const entry = lock.packages?.[installer === "npm" ? `node_modules/${identity.name}` : identity.name];
    const manifest = await readInstalledJson(files, path.join(packagePath, "package.json"));
    for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
      for (const [requirement, specifier] of Object.entries(manifest[field] ?? {})) {
        if (isPrivateSafeBashPackage(requirement) || specifier.startsWith("npm:") && isPrivateSafeBashPackage(specifier.slice(4))) {
          throw new Error(`${identity.name}: Private safe-bash requirement: ${requirement}`);
        }
      }
    }
    const directVersion = identity.name === "@poe-platform/safe-fs" ? undefined : identity.version;
    const matchesLock = installer === "npm"
      ? lock.packages?.[""]?.dependencies?.[identity.name] === directVersion &&
        entry?.version === identity.version && entry.resolved === identity.tarball && entry.integrity === identity.integrity && !entry.link
      : lock.workspaces[""].dependencies?.[identity.name] === directVersion &&
        entry?.[0] === `${identity.name}@${identity.version}` && entry.length === 4 &&
        (entry[1] || `${registry}/${identity.name}/-/${identity.name.split("/").at(-1)}-${identity.version}.tgz`) === identity.tarball &&
        entry[3] === identity.integrity;
    if (!matchesLock ||
        manifest.name !== identity.name || manifest.version !== identity.version ||
        await files.realpath(packagePath) !== packagePath) {
      throw new Error(`${identity.name}: installed identity differs from verified public archive`);
    }
  }
  await verifyInstalledRuntimeTree(files, path.join(consumer, "node_modules"));
}

export async function verifyInstalledRuntimeTree(files, modules) {
  // Bundled runtimes do not appear in npm's lockfile or necessarily in imports.
  const canonical = await files.realpath(path.join(modules, "@poe-platform/safe-fs"));
  for (const entry of await files.readdir(modules, { recursive: true, withFileTypes: true })) {
    if (entry.isSymbolicLink()) {
      const target = await files.realpath(path.join(entry.parentPath, entry.name));
      if (target !== modules && !target.startsWith(`${modules}${path.sep}`)) {
        throw new Error(`Installed link escapes node_modules: ${entry.parentPath}/${entry.name}`);
      }
    }
    if ((!entry.isFile() && !entry.isSymbolicLink()) || entry.name !== "package.json") continue;
    const manifest = await readInstalledJson(files, path.join(entry.parentPath, entry.name));
    for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
      for (const [name, specifier] of Object.entries(manifest[field] ?? {})) {
        const value = specifier.trim();
        if (value === "." || value === ".." ||
            ["file:", "link:", "workspace:", "./", "../", "~/", ".\\", "..\\", "~\\"].some(prefix => value.startsWith(prefix)) ||
            path.posix.isAbsolute(value) || path.win32.isAbsolute(value)) {
          throw new Error(`Local runtime dependency: ${entry.parentPath} ${field}.${name} = ${specifier}`);
        }
        // Optional peers and bundled requirements may be absent from the lock.
        // Check their declared sources even when this installation skips them.
        if (!value.startsWith("npm:") && (URL.canParse(value) || value.includes("/") || value.includes("\\"))) {
          try { registryUrl(value); }
          catch { throw new Error(`Non-public runtime dependency: ${entry.parentPath} ${field}.${name}`); }
        }
      }
    }
    if (manifest.name !== "@poe-platform/safe-fs" && manifest.name !== "@poe-code/safe-fs") continue;
    if (await files.realpath(entry.parentPath) !== canonical) {
      throw new Error(`Duplicate SafeFS runtime: ${entry.parentPath}`);
    }
  }
}

const importSmoke = `
import assert from "node:assert/strict";
import * as safeFs from "@poe-platform/safe-fs";
import * as safeBash from "@poe-platform/safe-bash";
import * as nodeBash from "@poe-platform/safe-bash/node";
import { createMetadataCommands } from "@poe-platform/safe-bash/commands/metadata";
import * as contracts from "@poe-platform/safe-bash/contracts/command";
import * as values from "@poe-platform/safe-bash/contracts/value";
import { createExiftoolCommand, createExiftoolArguments } from "@poe-platform/safe-bash/commands/exiftool";
import { createWkhtmltopdfCommand } from "@poe-platform/safe-bash/commands/wkhtmltopdf";
import { baseAgentCommands } from "@poe-platform/safe-bash/registry";
import { trashCommands } from "@poe-platform/safe-bash/commands/trash";
assert.equal(typeof safeFs.createMemoryFuseFileSystem, "function");
assert.equal(typeof safeBash.Shell, "function");
// The Node entry adds its worker-backed timeout policy to the portable shell.
assert.ok(nodeBash.Shell.prototype instanceof safeBash.Shell);
assert.equal(safeFs.FsError, safeBash.FsError);
assert.ok(createMetadataCommands().length > 0);
assert.equal(safeBash.commandRuntimeIdentity, contracts.commandRuntimeIdentity);
assert.equal(safeBash.CommandArgumentIdentityError, contracts.CommandArgumentIdentityError);
assert.equal(createExiftoolCommand().runtimeIdentity, contracts.commandRuntimeIdentity);
assert.equal(createWkhtmltopdfCommand().runtimeIdentity, contracts.commandRuntimeIdentity);
const sdk = createExiftoolArguments({ files: ["/missing.png"], format: "json" }, { signal: new AbortController().signal });
assert.equal(contracts.getCommandArguments({ args: sdk.args, argumentValues: sdk }), sdk);
const raw = contracts.createCommandArguments([values.shellValueFromBytes(Uint8Array.of(255)), values.shellValueFromBytes(Uint8Array.of(254))]);
assert.equal(raw.args[0], raw.args[1]);
assert.deepEqual([...raw.bytes(0)], [255]);
assert.deepEqual([...raw.bytes(1)], [254]);
assert.throws(() => contracts.getCommandArguments({ args: [...raw.args], argumentValues: raw }), safeBash.CommandArgumentIdentityError);
// Standalone releases must preserve ordinary removal even with trash installed.
const removalFs = safeFs.createMemoryFuseFileSystem();
const removalShell = new safeBash.Shell({ fs: removalFs });
try {
  const trashCalls = [];
  removalFs.trashPut = async (parent, name) => {
    assert.equal(parent, removalFs.root);
    assert.equal(new TextDecoder().decode(name), "trash-file");
    trashCalls.push("put");
    await safeFs.renameFusePath(removalFs, "/trash-file", "/trashed-file");
  };
  removalFs.trashList = async directory => {
    assert.equal(directory, removalFs.root);
    trashCalls.push("list");
    return [{ item: "trashed-file", path: "/trash-file", deletionDate: "2026-12-01" }];
  };
  removalFs.trashRestore = async (directory, item) => {
    assert.equal(directory, removalFs.root);
    assert.equal(item, "trashed-file");
    trashCalls.push("restore");
    await safeFs.renameFusePath(removalFs, "/trashed-file", "/trash-file");
  };
  try {
    removalShell.use(baseAgentCommands()).use(trashCommands({ replace: true }));
    await safeFs.writeFuseFile(removalFs, "/remove-file", new TextEncoder().encode("remove"));
    await safeFs.mkdirFusePath(removalFs, "/remove-directory/nested", { recursive: true });
    await safeFs.writeFuseFile(removalFs, "/remove-directory/nested/file", new TextEncoder().encode("remove tree"));
    for (const [command, filename] of [
      ["rm /remove-file", "/remove-file"],
      ["rm -rf /remove-directory", "/remove-directory"]
    ]) {
      const result = await removalShell.exec(command);
      assert.equal(result.exitCode, 0, command + ": " + result.stderr);
      assert.equal(result.stdout, "", command);
      assert.equal(result.stderr, "", command);
      assert.deepEqual(trashCalls, [], "Ordinary rm must not invoke trash");
      await assert.rejects(safeFs.readFuseFile(removalFs, filename),
        error => error instanceof safeFs.FsError && error.code === "ENOENT", "Ordinary rm must remove " + filename);
    }
    await safeFs.writeFuseFile(removalFs, "/trash-file", new TextEncoder().encode("restore me"));
    const trashed = await removalShell.exec("trash-put /trash-file");
    assert.equal(trashed.exitCode, 0, trashed.stderr);
    assert.deepEqual(trashCalls, ["put"], "Explicit trash must invoke filesystem trash");
    await assert.rejects(safeFs.readFuseFile(removalFs, "/trash-file"),
      error => error instanceof safeFs.FsError && error.code === "ENOENT");
    assert.equal(new TextDecoder().decode(await safeFs.readFuseFile(removalFs, "/trashed-file")), "restore me");
    const listed = await removalShell.exec("trash-list");
    assert.equal(listed.exitCode, 0, listed.stderr);
    assert.equal(listed.stdout, "trashed-file\\t2026-12-01\\t/trash-file\\n");
    const restored = await removalShell.exec("trash-restore trashed-file");
    assert.equal(restored.exitCode, 0, restored.stderr);
    assert.deepEqual(trashCalls, ["put", "list", "restore"]);
  } finally {
    await removalShell.dispose();
  }
  assert.equal(new TextDecoder().decode(await safeFs.readFuseFile(removalFs, "/trash-file")), "restore me",
    "Shell disposal must preserve the caller's filesystem and restored contents");
} finally {
  await removalFs.destroy();
}
`;

const safeJsSmoke = `
import assert from "node:assert/strict";
import { run, makeFsModule } from "@poe-platform/safe-js";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-platform/safe-fs/core";
const fs = createMemoryFuseFileSystem();
try {
  const result = await run('import * as fs from "fs"; await fs.writeFile("/published", "SafeJS"); return await fs.readFile("/published", "utf8");', {
    modules: { fs: makeFsModule({ adapter: fs }) }
  });
  assert.equal(result.ok, true);
  assert.equal(result.returnValue, "SafeJS");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/published")), "SafeJS");
} finally {
  await fs.destroy();
}
`;

const combinedSmoke = importSmoke + `
import { run, makeFsModule } from "@poe-platform/safe-js";
const fs = safeFs.createMemoryFuseFileSystem();
try {
  const shell = new safeBash.Shell({ fs }).use(safeBash.standardCommands());
  const result = await run('import * as fs from "fs"; await fs.writeFile("/shared", "SafeJS"); return await fs.readFile("/shared", "utf8");', {
    modules: { fs: makeFsModule({ adapter: fs }) }
  });
  assert.equal(result.ok, true);
  assert.equal(result.returnValue, "SafeJS");
  const read = await shell.exec("cat /shared");
  assert.equal(read.exitCode, 0, read.stderr);
  assert.equal(read.stdout, "SafeJS");
  const removed = await shell.exec("rm /shared");
  assert.equal(removed.exitCode, 0, removed.stderr);
  await assert.rejects(safeFs.readFuseFile(fs, "/shared"), error => error instanceof safeFs.FsError && error.code === "ENOENT");
} finally {
  await fs.destroy();
}
`;

const toolcraftSmoke = `
import { defineGroup } from "toolcraft";
import { toolcraftCommands } from "toolcraft/safe-bash";
import { S } from "toolcraft-schema";
import { defineApiCommand } from "toolcraft-openapi";
const toolcraftFs = safeFs.createMemoryFuseFileSystem();
try {
  const command = defineApiCommand({
    name: "write", params: S.Object({ value: S.String() }),
    handler: async ({ fs, params }) => {
      await fs.writeFile("/toolcraft", params.value);
      return await fs.readFile("/toolcraft");
    }
  });
  const shell = new safeBash.Shell({ fs: toolcraftFs }).use(safeBash.standardCommands()).use(toolcraftCommands(
    defineGroup({ name: "published", children: [command] }),
    { services: invocation => { assert.equal(safeFs.getFuseRuntimeIdentity(invocation.fs), safeFs.getFuseRuntimeIdentity(toolcraftFs)); return {}; } }
  ));
  const result = await shell.exec("published write --value shared --output json");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { result: "shared" });
  assert.equal(new TextDecoder().decode(await safeFs.readFuseFile(toolcraftFs, "/toolcraft")), "shared");
  const read = await shell.exec("cat /toolcraft");
  assert.equal(read.exitCode, 0, read.stderr);
  assert.equal(read.stdout, "shared");
  const removed = await shell.exec("rm /toolcraft");
  assert.equal(removed.exitCode, 0, removed.stderr);
  await assert.rejects(safeFs.readFuseFile(toolcraftFs, "/toolcraft"), error => error instanceof safeFs.FsError && error.code === "ENOENT");
} finally {
  await toolcraftFs.destroy();
}
`;

export async function verifyPublication({ package: selectedPackage = "safe-bash", version, source, sourceRef = "refs/heads/main", withSafeJs, withToolcraft, withTerminalPilot, withPoeCode, consumerManifest, workDir, cloudflare = false, maxAttempts = 180, retryDelayMs = 10_000, timeoutMs = 2_400_000 }, {
  files = fs, fetch = globalThis.fetch, run = runCommand, sleep = delay, log = console.log
} = {}) {
  if (selectedPackage !== "safe-bash" && selectedPackage !== "safe-js") throw new Error("Package must be safe-bash or safe-js");
  if (cloudflare && selectedPackage !== "safe-bash") throw new Error("Cloudflare verification requires the SafeFS/Safe Bash release");
  const releases = (selectedPackage === "safe-js" ? ["safe-js"] : ["safe-fs", "safe-bash"])
    .map(name => ({ name: `@poe-platform/${name}`, version, source, workflow: ".github/workflows/release-safe.yml" }));
  const cohorts = [
    ["withSafeJs", withSafeJs, ["@poe-platform/safe-js"], ".github/workflows/release-safe.yml"],
    ["withToolcraft", withToolcraft, ["toolcraft", "toolcraft-schema", "toolcraft-openapi"], ".github/workflows/release-toolcraft.yml"],
    ["withTerminalPilot", withTerminalPilot, ["terminal-pilot", "terminal-pilot-mcp"], ".github/workflows/release-terminal-pilot.yml"],
    ["withPoeCode", withPoeCode, ["poe-code"], ".github/workflows/release.yml"]
  ];
  for (const [option, selection, names, workflow] of cohorts) {
    if (selection === undefined) continue;
    if (selectedPackage !== "safe-bash" || typeof selection !== "string" || selection.split("@").length !== 2) {
      throw new Error(`${option} requires the SafeFS/Safe Bash release and an exact version@source`);
    }
    const [version, source] = selection.split("@");
    releases.push(...names.map(name => ({ name, version, source, workflow })));
  }
  for (const { version, source } of releases) validateRelease(version, source);
  const manifest = consumerManifest === undefined ? undefined : await readInstalledJson(files, path.resolve(consumerManifest));
  if (consumerManifest !== undefined && (!manifest || typeof manifest !== "object" || Array.isArray(manifest))) {
    throw new Error("Consumer manifest must be a package.json object");
  }
  const packageNames = ["@poe-platform/safe-fs", "@poe-platform/safe-bash", ...cohorts.flatMap(([, , names]) => names)];
  // Let the published consumers resolve SafeFS themselves. Supplying it here
  // hides missing dependencies and peer ranges that select the wrong runtime.
  const dependencies = Object.fromEntries(releases
    .filter(({ name }) => name !== "@poe-platform/safe-fs")
    .map(({ name, version }) => [name, version]));
  const description = releases.map(({ name, version, source }) => `${name}@${version} from ${source}`).join(" + ");
  if (typeof sourceRef !== "string" ||
      !(sourceRef.startsWith("refs/heads/") || sourceRef.startsWith("refs/tags/")) ||
      sourceRef.includes("..") || sourceRef.includes("@{") ||
      [...sourceRef].some(character => character.charCodeAt(0) <= 32 || character.charCodeAt(0) === 127 || "~^:?*[\\".includes(character)) ||
      sourceRef.split("/").some(part => !part || part.startsWith(".") || part.endsWith(".") || part.endsWith(".lock"))) {
    throw new Error("An exact branch or tag source ref is required");
  }
  for (const [label, value, maximum] of [["maxAttempts", maxAttempts, 180], ["retryDelayMs", retryDelayMs, 10_000], ["timeoutMs", timeoutMs, 2_400_000]]) {
    if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new Error(`Invalid bounded ${label}`);
  }
  const root = path.resolve(workDir);
  await files.mkdir(root, { recursive: true });
  const signal = AbortSignal.timeout(timeoutMs);
  const identities = new Map();
  let lastFailure;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let directory;
    let registryPending = false;
    try {
      signal.throwIfAborted();
      log(`Verifying ${description}, attempt ${attempt}/${maxAttempts}`);
      const pending = [...releases];
      const manifests = [];
      for (const release of pending) {
        const { name, version } = release;
        const metadata = JSON.parse((await readRegistry(`${registry}/${encodeURIComponent(name)}/${version}`, { maxBytes: 1_048_576, signal }, fetch)).toString("utf8"));
        const source = release.source ?? metadata.gitHead;
        validateRelease(version, source);
        if (metadata.gitHead !== source) throw new Error(`${name}@${version}: registry source does not match ${source}`);
        release.source = source;
        const identity = metadataIdentity(metadata, name, version);
        if (identities.has(name) && JSON.stringify(identities.get(name)) !== JSON.stringify(identity)) throw new Error(`${name}: public archive identity changed during propagation`);
        identities.set(name, identity);
        manifests.push(metadata);
        if (selectedPackage === "safe-js" && name === "@poe-platform/safe-js") {
          const version = metadata.dependencies?.["@poe-platform/safe-fs"];
          validateRelease(version, source);
          // SafeJS keeps a separately published SafeFS pin. Verify that receipt
          // too, while leaving npm/Bun responsible for resolving the dependency.
          pending.push({ name: "@poe-platform/safe-fs", version,
            workflow: ".github/workflows/release-safe.yml", sourceRef: "refs/heads/main" });
        }
      }
      if (manifest) {
        for (const selector of Object.keys(manifest.patchedDependencies ?? {})) {
          if (packageNames.some(name => selector === name || selector.startsWith(`${name}@`))) {
            throw new Error(`Consumer ${selector}: patched packages cannot be verified against unmodified public archives`);
          }
        }
        let directPackages = 0;
        function checkPins(entries, field, parent) {
          const direct = field !== "overrides" && field !== "resolutions";
          for (const [key, specifier] of Object.entries(entries ?? {})) {
            if (field === "dependencies" && Object.hasOwn(manifest.optionalDependencies ?? {}, key)) continue;
            const selectedName = packageNames.find(name => key === name || key.startsWith(`${name}@`));
            if (!selectedName && packageNames.some(name => key.includes(name))) {
              throw new Error(`Consumer ${key}: unsupported package selector`);
            }
            const name = key === "." ? parent : selectedName ?? key;
            if (!direct && specifier && typeof specifier === "object") {
              checkPins(specifier, field, name);
              continue;
            }
            let alias;
            const url = typeof specifier === "string" ? URL.parse(specifier) : null;
            if (url?.origin === registry) {
              const pathname = decodeURIComponent(url.pathname);
              const separator = pathname.indexOf("/-/");
              if (separator !== -1) alias = pathname.slice(1, separator);
            }
            if (typeof specifier === "string" && specifier.startsWith("npm:")) {
              const separator = specifier.indexOf("@", 5);
              alias = separator === -1 ? specifier.slice(4) : specifier.slice(4, separator);
            }
            const canonicalAlias = alias?.replace("@poe-code/", "@poe-platform/");
            if (packageNames.includes(canonicalAlias) && (alias !== name || alias !== canonicalAlias)) {
              throw new Error(`Consumer ${name}: use the canonical ${canonicalAlias} package name`);
            }
            if (!packageNames.includes(name)) continue;
            const identity = identities.get(name);
            if (!identity) throw new Error(`Consumer ${name}: package is missing from the verification selection`);
            const compatiblePeer = field === "peerDependencies" && typeof specifier === "string" && semver.satisfies(identity.version, specifier);
            if (!compatiblePeer && specifier !== identity.version && specifier !== identity.tarball && specifier !== `npm:${name}@${identity.version}`) {
              throw new Error(`Consumer ${name}: ${specifier} does not match ${identity.version} or its public tarball`);
            }
            if (direct) directPackages++;
          }
        }
        for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "overrides", "resolutions"]) checkPins(manifest[field], field);
        if (!directPackages) throw new Error("Consumer manifest has no direct packages from the verification selection");
        log("Consumer manifest package pins match the verified cohort; unrelated dependencies are outside this check");
      }
      for (const manifest of manifests) {
        for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
          for (const [name, specifier] of Object.entries(manifest[field] ?? {})) {
            if (field === "dependencies" && Object.hasOwn(manifest.optionalDependencies ?? {}, name)) continue;
            const identity = identities.get(name);
            if (!identity) continue;
            const range = typeof specifier === "string" && specifier.startsWith(`npm:${name}@`)
              ? specifier.slice(name.length + 5) : specifier;
            if (specifier !== identity.tarball && !(typeof range === "string" && semver.satisfies(identity.version, range))) {
              throw new Error(`${manifest.name}@${manifest.version}: ${field}.${name} requires ${specifier}, selected ${identity.version}`);
            }
          }
        }
      }
      // Reject incompatible consumers before large downloads or archive outages
      // can delay the actionable pin mismatch.
      for (const { name, version, source, workflow, sourceRef: dependencyRef } of pending) {
        const identity = identities.get(name);
        const hash = createHash("sha512");
        const bytes = await readRegistry(identity.tarball, { maxBytes: 268_435_456, signal, onChunk: chunk => hash.update(chunk) }, fetch);
        if (`sha512-${hash.digest("base64")}` !== identity.integrity) throw new Error(`${name}: downloaded archive integrity mismatch`);
        const attestations = JSON.parse((await readRegistry(identity.attestations, { maxBytes: 4_194_304, signal }, fetch)).toString("utf8"));
        verifySource(attestations, identity, source, dependencyRef ?? sourceRef, workflow);
        log(`Downloaded ${name}@${version}: ${bytes} bytes, ${identity.integrity}, source ${source}`);
      }
      signal.throwIfAborted();
      directory = await files.mkdtemp(path.join(root, "attempt-"));
      const args = ["--ignore-scripts", "--no-audit", "--no-fund", "--workspaces=false", "--package-lock=true",
        "--prefer-online", "--prefer-offline=false", "--offline=false", "--fetch-retries=0", "--fetch-timeout=30000",
        `--registry=${registry}`];
      for (const installer of ["npm", "bun"]) {
        const installRoot = path.join(directory, installer);
        const consumer = path.join(installRoot, "consumer");
        const home = path.join(installRoot, "home");
        await files.mkdir(consumer, { recursive: true });
        await files.mkdir(home);
        const userconfig = path.join(installRoot, "user.npmrc");
        const globalconfig = path.join(installRoot, "global.npmrc");
        await files.writeFile(userconfig, "");
        await files.writeFile(globalconfig, "");
        await files.writeFile(path.join(consumer, "package.json"), JSON.stringify({
          name: "safe-publication-consumer", version: "0.0.0", private: true, type: "module",
          dependencies,
          devDependencies: {
            typescript: "https://registry.npmjs.org/@typescript/typescript6/-/typescript6-6.0.2.tgz",
            "@types/node": "https://registry.npmjs.org/@types/node/-/node-25.9.4.tgz"
          }
        }));
        const env = { PATH: process.env.PATH, HOME: home, TMPDIR: installRoot, npm_config_userconfig: userconfig, npm_config_globalconfig: globalconfig };
        log(`Resolving and installing public ${installer} dependencies with an empty cache`);
        if (installer === "npm") {
          try {
            await run("npm", ["install", "--json", "--save-exact", ...args.filter(arg => !withTerminalPilot || arg !== "--ignore-scripts"),
              `--cache=${path.join(installRoot, "install-cache")}`, ...Object.entries(dependencies).map(([name, version]) => `${name}@${version}`)],
              { cwd: consumer, env, signal, timeout: 120_000 });
          } catch (error) {
            // npm can still reach a stale registry replica after our receipts
            // propagate. Only missing releases justify another consumer attempt.
            try { registryPending = ["E404", "ETARGET"].includes(JSON.parse(error.stdout).error?.code); }
            catch { /* Unstructured failures are not propagation evidence. */ }
            throw error;
          }
        } else {
          await files.writeFile(path.join(consumer, ".npmrc"),
            `registry=${registry}\n@poe-platform:registry=${registry}\n@poe-code:registry=${registry}\n`);
          await run("bun", ["install", ...(withTerminalPilot ? [] : ["--ignore-scripts"]), "--no-cache", `--registry=${registry}`], {
            cwd: consumer, env: { ...env, BUN_INSTALL_CACHE_DIR: path.join(installRoot, "bun-install-cache") },
            signal, timeout: 120_000
          });
        }
        await verifyInstalled(files, consumer, identities.values(), installer);
        const cloudflareGuest = cloudflare ? await verifyCloudflareArtifacts(files, path.join(consumer, "node_modules", "@poe-platform/safe-bash")) : undefined;
        await files.writeFile(path.join(consumer, "fuse-consumer.mjs"), await files.readFile(new URL("../fixtures/safe-fuse-consumer.mjs", import.meta.url)));
        const smoke = (withSafeJs ? combinedSmoke : selectedPackage === "safe-js" ? safeJsSmoke : importSmoke) +
          (withToolcraft ? toolcraftSmoke : "") + '\nawait import("./fuse-consumer.mjs");';
        await run(process.execPath, ["--permission", "--allow-fs-read=" + consumer, "--input-type=module", "--eval", smoke], { cwd: consumer, env: { ...env, PATH: "" }, signal, timeout: 30_000 });
        if (cloudflare) await run(process.execPath, ["--permission", "--allow-fs-read=" + consumer, "--input-type=module", "--eval", `
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { encodeBrowserProfile, parseBrowserProfile, restoreBrowserProfile, checkpointBrowserProfile } from "@poe-platform/safe-bash/playwright";
const { loadBrowserRunCodeGuestSource } = await import(pathToFileURL(${JSON.stringify(cloudflareGuest)}).href);
const guest = await loadBrowserRunCodeGuestSource(AbortSignal.timeout(30_000));
assert.ok(guest.includes("cloudflare:workers") && guest.includes("browser-user-code.js"), "Decompressed Cloudflare guest is missing source contracts");
const profile = { state: { cookies: [], origins: [] }, tabs: ["about:blank"], selected: 0 };
const limits = { maxBytes: 4096, maxTabs: 2 };
assert.deepEqual(parseBrowserProfile(encodeBrowserProfile(profile, limits), limits), profile);
assert.equal(typeof restoreBrowserProfile, "function");
assert.equal(typeof checkpointBrowserProfile, "function");
`], { cwd: consumer, env: { ...env, PATH: "" }, signal, timeout: 30_000 });
        await run("bun", ["--no-install", "--no-env-file", "--eval", smoke], { cwd: consumer, env, signal, timeout: 30_000 });
        const nativeFixture = path.join(consumer, "native-fuse-consumer.mjs");
        await files.writeFile(nativeFixture, await files.readFile(new URL("../fixtures/native-fuse-consumer.mjs", import.meta.url)));
        log(`Checking ${installer} installed native FUSE reads, directories, retained mutations and cleanup under Node and Bun`);
        await run(process.execPath, ["--permission", "--allow-fs-read=" + consumer, "--allow-fs-write=" + consumer, "--allow-addons", nativeFixture],
          { cwd: consumer, env: { ...env, PATH: "" }, signal, timeout: 30_000 });
        await run("bun", ["--no-install", "--no-env-file", nativeFixture], { cwd: consumer, env, signal, timeout: 30_000 });
        if (withPoeCode) {
          await files.writeFile(path.join(consumer, "root-fuse-consumer.mts"),
            await files.readFile(new URL("../fixtures/root-fuse-consumer.mts", import.meta.url)));
        }
        if (withTerminalPilot) {
          await files.writeFile(path.join(consumer, "terminal-pilot-consumer.mts"),
            await files.readFile(new URL("../../packages/terminal-pilot/scripts/fuse-consumer.mts", import.meta.url), "utf8") + `
import { createTerminalPilotMCPGroup } from "terminal-pilot-mcp";
const mcpGroup = createTerminalPilotMCPGroup();
export const terminalPilotGroup = defineGroup({
  name: "published", children: [install, uninstall, mcpGroup]
});
assert.equal(terminalPilotGroup.children.length, 3);
assert.ok(mcpGroup.children.length > 0);
assert.ok(mcpGroup.children.every(command => command.scope?.includes("mcp")));
`);
        }
        await files.writeFile(path.join(consumer, "producer.mts"), `
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";
${selectedPackage === "safe-js" ? 'import { makeFsModule } from "@poe-platform/safe-js";' : 'import { Shell } from "@poe-platform/safe-bash";'}
export const fs = createMemoryFuseFileSystem();
export const consumer = ${selectedPackage === "safe-js" ? "makeFsModule({ adapter: fs })" : "new Shell({ fs })"};
${withSafeJs ? 'import { makeFsModule } from "@poe-platform/safe-js";\nexport const fsModule = makeFsModule({ adapter: fs });' : ""}
${withToolcraft ? `import { defineGroup } from "toolcraft";
import { toolcraftCommands, type ToolcraftInvocation } from "toolcraft/safe-bash";
import { S } from "toolcraft-schema";
import { defineApiCommand } from "toolcraft-openapi";
export const toolcraftFs: ToolcraftInvocation["fs"] = fs;
export const toolcraftPlugin = toolcraftCommands(defineGroup({ name: "published", children: [
  defineApiCommand({ name: "read", params: S.Object({}), handler: ({ fs }) => fs.readFile("/published") })
] }));
new Shell({ fs: toolcraftFs }).use(toolcraftPlugin);` : ""}
${withTerminalPilot ? `import { services } from "./terminal-pilot-consumer.mjs";
export { services, terminalPilotGroup } from "./terminal-pilot-consumer.mjs";
if (services.terminalPilotInstaller?.fs) new Shell({ fs: services.terminalPilotInstaller.fs });` : ""}
${withPoeCode ? 'export { fs as rootFs, Shell as RootShell, makeFsModule as rootFsModule } from "./root-fuse-consumer.mjs";' : ""}
`);
        await files.writeFile(path.join(consumer, "consumer.mts"), `
import { fs, consumer } from "./types/producer.mjs";
import { readFuseFile, type FuseFileSystem } from "@poe-platform/safe-fs/core";
${["@poe-platform/safe-fs", "@poe-platform/safe-fs/core", "@poe-platform/safe-fs/contracts", ...(withPoeCode ? ["poe-code/safe-fs", "poe-code/safe-fs/core"] : [])].flatMap((specifier, index) =>
  ["FileSystem", "FileDescriptor", "FileSystemCapabilities"].map(name =>
    `// @ts-expect-error The inode FUSE API must not retain the legacy ${name} export.\ntype Legacy${name}${index} = import(${JSON.stringify(specifier)}).${name};`
  )).join("\n")}
${selectedPackage === "safe-js" ? 'import { run, makeFsModule } from "@poe-platform/safe-js";' : 'import { Shell } from "@poe-platform/safe-bash";'}
const canonical: FuseFileSystem = fs;
await readFuseFile(canonical, "/published");
// These calls are compiled only. Valid-input checks alone also accept any or erased brands.
// @ts-expect-error Emitted filesystem declarations must reject incomplete adapters.
const invalidFs: typeof fs = {};
// @ts-expect-error Inodes must remain opaque rather than accepting numeric identifiers.
await fs.getattr(1n);
// @ts-expect-error An unbranded object must not manufacture an inode.
const invalidInode: typeof fs.root = {};
const file = await fs.open(fs.root, { access: "read" });
const directory = await fs.opendir(fs.root);
// @ts-expect-error File and directory handles must retain distinct nominal identities.
await fs.read(fs.root, directory, 0n, 1);
// @ts-expect-error Directory reads must reject file handles.
await fs.readdir(fs.root, file, 0n, 1);
// @ts-expect-error File handles must not be usable as inodes.
await fs.getattr(file);
// @ts-expect-error The public consumer must reject incomplete filesystem adapters.
${selectedPackage === "safe-js" ? 'makeFsModule({ adapter: {} });' : 'new Shell({ fs: {} });'}
${selectedPackage === "safe-js" ? 'await run("return 1", { modules: { fs: consumer } });' : 'const shell: Shell = consumer;\nawait shell.exec("pwd");\nnew Shell({ fs: canonical });'}
${withSafeJs ? 'import { run, makeFsModule } from "@poe-platform/safe-js";\nimport { fsModule } from "./types/producer.mjs";\nawait run("return 1", { modules: { fs: fsModule } });\nmakeFsModule({ adapter: canonical });\n// @ts-expect-error SafeJS must reject incomplete filesystem adapters.\nmakeFsModule({ adapter: {} });' : ""}
${withToolcraft ? `import { toolcraftFs, toolcraftPlugin } from "./types/producer.mjs";
const toolcraftCanonical: FuseFileSystem = toolcraftFs;
await readFuseFile(toolcraftCanonical, "/published");
new Shell({ fs: toolcraftFs }).use(toolcraftPlugin);
// @ts-expect-error Toolcraft's emitted filesystem must reject incomplete adapters.
const invalidToolcraftFs: typeof toolcraftFs = {};` : ""}
${withTerminalPilot ? `import { services, terminalPilotGroup } from "./types/producer.mjs";
import { defineGroup } from "toolcraft";
if (!services.terminalPilotInstaller?.fs) throw new Error("Missing installer filesystem");
const installerFs: FuseFileSystem = services.terminalPilotInstaller.fs;
const installer: typeof services = { terminalPilotInstaller: { fs: canonical } };
// @ts-expect-error The emitted installer service must reject incomplete filesystem adapters.
const invalidInstaller: typeof services = { terminalPilotInstaller: { fs: {} } };
new Shell({ fs: installerFs });
defineGroup({ name: "consumer", children: [terminalPilotGroup] });` : ""}
${withPoeCode ? `import { rootFs, RootShell, rootFsModule } from "./types/producer.mjs";
const rootCanonical: FuseFileSystem = rootFs;
new Shell({ fs: rootCanonical });
new RootShell({ fs: canonical });
rootFsModule({ adapter: canonical });
// @ts-expect-error The root's emitted filesystem must reject incomplete adapters.
const invalidRootFs: typeof rootFs = {};
// @ts-expect-error The root Shell must reject incomplete filesystem adapters.
new RootShell({ fs: {} });
// @ts-expect-error The root SafeJS module must reject incomplete filesystem adapters.
rootFsModule({ adapter: {} });` : ""}
`);
        const compile = ["--permission", "--allow-fs-read=" + consumer, "--allow-fs-write=" + consumer,
          path.join(consumer, "node_modules/typescript/bin/tsc6"), "--module", "NodeNext", "--target", "ES2022",
          "--strict", "--noEmitOnError", "--types", "node"];
        log(`Checking ${installer} installed public types and emitted consumer declarations`);
        await run(process.execPath, [...compile, "--declaration", "--emitDeclarationOnly", "--outDir", "types", "producer.mts"],
          { cwd: consumer, env: { ...env, PATH: "" }, signal, timeout: 30_000 });
        await run(process.execPath, [...compile, "--noEmit", "consumer.mts"],
          { cwd: consumer, env: { ...env, PATH: "" }, signal, timeout: 30_000 });
        if (withPoeCode) {
          const fixture = path.join(consumer, "root-fuse-consumer.mts");
          await run(process.execPath, ["--permission", "--allow-fs-read=" + consumer, fixture],
            { cwd: consumer, env: { ...env, PATH: "" }, signal, timeout: 30_000 });
          await run("bun", ["--no-install", "--no-env-file", fixture], { cwd: consumer, env, signal, timeout: 30_000 });
        }
        if (withTerminalPilot) {
          const fixture = path.join(consumer, "terminal-pilot-consumer.mts");
          await run(process.execPath, ["--permission", "--allow-fs-read=" + consumer, "--allow-addons", fixture],
            { cwd: consumer, env: { ...env, PATH: "" }, signal, timeout: 30_000 });
          await run("bun", ["--no-install", "--no-env-file", fixture], { cwd: consumer, env, signal, timeout: 30_000 });
        }
      }
      signal.throwIfAborted();
      log(`Verified ${description}: public archives, integrity, provenance source consistency, independent fresh-cache npm and Bun installations, Node and Bun imports and FUSE behavior, strict public types and emitted declarations`);
      return;
    } catch (error) {
      lastFailure = String(error.stdout?.trim() || (error.message ?? error)).slice(0, 2_048);
      log(`Attempt ${attempt} failed: ${lastFailure}`);
      // A later good response must not erase failed integrity or source checks.
      // Retry only missing releases, throttling and transient registry failures.
      if (!registryPending && ![404, 429, 500, 502, 503, 504].includes(error.status)) break;
    } finally {
      if (directory) await files.rm(directory, { recursive: true, force: true });
    }
    if (attempt === maxAttempts || signal.aborted) break;
    try { await sleep(retryDelayMs, undefined, { signal }); }
    catch (error) { lastFailure = `${lastFailure}; ${error.message}`; break; }
  }
  throw new Error(`Public verification failed for ${version} from ${source}: ${lastFailure}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const { values } = parseArgs({ options: {
      package: { type: "string", default: "safe-bash" },
      version: { type: "string" }, source: { type: "string" }, "source-ref": { type: "string", default: "refs/heads/main" }, "work-dir": { type: "string" },
      cloudflare: { type: "boolean", default: false },
      "with-safe-js": { type: "string" },
      "with-toolcraft": { type: "string" },
      "with-terminal-pilot": { type: "string" },
      "with-poe-code": { type: "string" },
      "consumer-manifest": { type: "string" },
      attempts: { type: "string", default: "180" }, "timeout-ms": { type: "string", default: "2400000" }
    } });
    await verifyPublication({ package: values.package, version: values.version, source: values.source, sourceRef: values["source-ref"], withSafeJs: values["with-safe-js"], withToolcraft: values["with-toolcraft"], withTerminalPilot: values["with-terminal-pilot"], withPoeCode: values["with-poe-code"], consumerManifest: values["consumer-manifest"], cloudflare: values.cloudflare, workDir: values["work-dir"] ?? "out/safe-publication",
      maxAttempts: Number(values.attempts), timeoutMs: Number(values["timeout-ms"]) });
  } catch (error) {
    console.error(String(error.message ?? error).slice(0, 4_096));
    process.exitCode = 1;
  }
}
