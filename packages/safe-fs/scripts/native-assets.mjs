import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import * as filesystem from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { release } from "node:os";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const headerNames = ["node_api.h", "node_api_types.h", "js_native_api.h", "js_native_api_types.h"];

function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function relativePath(value) {
  assert.equal(typeof value, "string", "native asset path must be text");
  assert.ok(value.length > 0 && value.length <= 256 && !value.includes("\\") && !value.includes(":"));
  assert.ok(value.split("/").every(part => part && part !== "." && part !== ".." && !part.includes("\0")), "invalid native asset path");
  return value;
}

function targetName(target) {
  assert.ok(target && ["linux", "darwin"].includes(target.platform) && ["x64", "arm64"].includes(target.arch), "invalid native target");
  if (target.platform === "darwin") {
    assert.ok(target.libc === undefined && target.minimumLibc === undefined && target.minimumOS === "13.0", "invalid Darwin target");
    return `${target.platform}-${target.arch}`;
  }
  assert.ok(["glibc", "musl"].includes(target.libc) && target.minimumOS === undefined, "invalid Linux target");
  if (target.libc === "glibc") {
    const minimum = versionParts(target.minimumLibc);
    assert.equal(minimum.length, 2, "invalid glibc floor");
    assert.ok(minimum[0] > 2 || minimum[0] === 2 && minimum[1] >= 31, "invalid glibc floor");
  } else assert.equal(target.minimumLibc, undefined, "musl version must not be inferred");
  return `${target.platform}-${target.arch}-${target.libc}`;
}

function versionParts(value) {
  assert.ok(typeof value === "string" && value.length > 0 && value.length <= 32, "invalid libc version");
  const parts = value.split(".");
  assert.ok(parts.length >= 2 && parts.length <= 4 && parts.every(part => part.length > 0
    && [...part].every(character => "0123456789".includes(character))), "invalid libc version");
  return parts.map(Number);
}

function supported(target, host) {
  if (target.platform !== host.platform || target.arch !== host.arch) return false;
  if (target.platform === "darwin") return typeof host.kernelRelease === "string" && versionParts(host.kernelRelease)[0] >= 22;
  if (target.libc !== host.libc) return false;
  if (target.libc === "musl") return true;
  if (typeof host.libcVersion !== "string") return false;
  const actual = versionParts(host.libcVersion);
  const minimum = versionParts(target.minimumLibc);
  for (let index = 0; index < Math.max(actual.length, minimum.length); index++) {
    if ((actual[index] ?? 0) !== (minimum[index] ?? 0)) return (actual[index] ?? 0) > (minimum[index] ?? 0);
  }
  return true;
}

function validateNativeBinary(bytes, target) {
  if (target.platform !== "linux") return;
  const range = (offset, length, end = bytes.length) => {
    assert.ok(Number.isSafeInteger(offset) && Number.isSafeInteger(length) && offset >= 0 && length >= 0
      && offset <= end && length <= end - offset, "invalid ELF bounds");
  };
  const word = offset => {
    range(offset, 8);
    const value = bytes.readBigUInt64LE(offset);
    assert.ok(value <= BigInt(Number.MAX_SAFE_INTEGER), "invalid ELF offset");
    return Number(value);
  };
  range(0, 64);
  assert.ok(bytes.subarray(0, 7).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]))
    && bytes.readUInt16LE(16) === 3 && bytes.readUInt16LE(18) === (target.arch === "x64" ? 62 : 183)
    && bytes.readUInt16LE(58) === 64, "invalid ELF target or format");
  const table = word(40), count = bytes.readUInt16LE(60);
  assert.ok(count > 0, "ELF section metadata is required");
  range(table, count * 64);
  const section = index => {
    assert.ok(Number.isInteger(index) && index >= 0 && index < count, "invalid ELF section link");
    const offset = table + index * 64;
    return {type: bytes.readUInt32LE(offset + 4), offset: word(offset + 24), size: word(offset + 32), link: bytes.readUInt32LE(offset + 40)};
  };
  for (let index = 0; index < count; index++) {
    const required = section(index);
    if (required.type !== 0x6ffffffe) continue;
    range(required.offset, required.size);
    const strings = section(required.link);
    assert.equal(strings.type, 3, "invalid ELF version string table");
    range(strings.offset, strings.size);
    const end = required.offset + required.size;
    let remaining = Math.floor(required.size / 16);
    const record = offset => { assert.ok(remaining-- > 0, "overlapping ELF version records"); range(offset, 16, end); };
    let cursor = required.offset;
    for (;;) {
      record(cursor);
      assert.equal(bytes.readUInt16LE(cursor), 1, "invalid ELF version record");
      const total = bytes.readUInt16LE(cursor + 2), first = bytes.readUInt32LE(cursor + 8);
      assert.ok(total > 0 && first >= 16, "invalid ELF version auxiliary records");
      let auxiliary = cursor + first;
      for (let item = 0; item < total; item++) {
        record(auxiliary);
        const name = bytes.readUInt32LE(auxiliary + 8);
        assert.ok(name < strings.size, "invalid ELF version name");
        const start = strings.offset + name, stringEnd = strings.offset + strings.size;
        if (bytes.toString("utf8", start, Math.min(start + 6, stringEnd)) === "GLIBC_") {
          assert.equal(target.libc, "glibc", "musl asset contains GLIBC requirements");
          let finish = start + 6;
          while (finish < stringEnd && finish - start <= 38 && bytes[finish] !== 0) finish++;
          assert.ok(finish < stringEnd && finish - start <= 38 && bytes[finish] === 0, "invalid GLIBC version name");
          const nameParts = bytes.toString("utf8", start + 6, finish).split(".");
          assert.ok(nameParts.length >= 2 && nameParts.length <= 4 && nameParts.every(part => part.length > 0 && part.length <= 6
            && [...part].every(character => "0123456789".includes(character))), "unrecognized GLIBC requirement");
          const actual = nameParts.map(Number), maximum = versionParts(target.minimumLibc);
          for (let part = 0; part < Math.max(actual.length, maximum.length); part++) {
            if ((actual[part] ?? 0) === (maximum[part] ?? 0)) continue;
            assert.ok((actual[part] ?? 0) < (maximum[part] ?? 0), "GLIBC requirement exceeds the declared target floor");
            break;
          }
        }
        const next = bytes.readUInt32LE(auxiliary + 12);
        assert.ok(item + 1 === total ? next === 0 : next >= 16, "invalid ELF version auxiliary chain");
        auxiliary += next;
      }
      const next = bytes.readUInt32LE(cursor + 12);
      if (next === 0) break;
      assert.ok(next >= 16, "invalid ELF version chain");
      cursor += next;
    }
  }
}

async function inspectPath(files, filename, create = false) {
  const absolute = path.resolve(filename);
  let current = path.parse(absolute).root;
  for (const part of absolute.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    let stat;
    try { stat = await files.lstat(current); }
    catch (error) {
      if (!create || error?.code !== "ENOENT") throw error;
      await files.mkdir(current);
      stat = await files.lstat(current);
    }
    assert.ok(!stat.isSymbolicLink(), `native asset path must not contain a symlink: ${current}`);
    if (current !== absolute || create) assert.ok(stat.isDirectory(), `native asset parent is not a directory: ${current}`);
  }
}

async function readBounded(files, filename, maximum) {
  await inspectPath(files, filename);
  const handle = await files.open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let failed = false;
  let failure;
  let contents;
  try {
    const before = await handle.stat();
    assert.ok(before.isFile() && Number.isSafeInteger(before.size) && before.size >= 0 && before.size <= maximum, `invalid native input size: ${filename}`);
    const bytes = Buffer.alloc(before.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const result = await handle.read(bytes, length, bytes.length - length, length);
      assert.ok(Number.isSafeInteger(result.bytesRead) && result.bytesRead >= 0 && result.bytesRead <= bytes.length - length);
      if (result.bytesRead === 0) break;
      length += result.bytesRead;
    }
    const after = await handle.stat();
    assert.ok(length === before.size && before.size === after.size && before.ino === after.ino
      && before.dev === after.dev && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs,
    `native input changed during read: ${filename}`);
    contents = bytes.subarray(0, length);
  } catch (error) {
    failed = true;
    failure = error;
  }
  try { await handle.close(); } catch (error) { if (!failed) throw error; }
  if (failed) throw failure;
  return contents;
}

export async function readNativeRegistry({ rootDir, files = filesystem }) {
  const packageDir = path.join(rootDir, "packages/safe-fs");
  const registry = JSON.parse((await readBounded(files, path.join(packageDir, "native/assets.json"), 16384)).toString("utf8"));
  assert.equal(registry.version, 1);
  assert.equal(registry.specifier, "#safe-fs-native-seek");
  for (const key of ["directory", "source", "loader", "declaration"]) relativePath(registry[key]);
  assert.ok(registry.source.endsWith(".c") && registry.loader.endsWith(".mjs") && registry.declaration.endsWith(".d.ts"));
  assert.equal(registry.napi, 6);
  assert.equal(registry.maxBinaryBytes, 1048576);
  assert.ok(Array.isArray(registry.targets) && registry.targets.length > 0 && registry.targets.length <= 8);
  const names = new Set();
  for (const target of registry.targets) {
    const name = targetName(target);
    assert.ok(!names.has(name), "duplicate native target");
    names.add(name);
  }
  return registry;
}

export function nativeImportMapping(registry, prefix = "") {
  const directory = path.posix.join(prefix, registry.directory);
  return { types: `./${directory}/loader.d.ts`, workerd: `./${path.posix.join(prefix, "node/native-seek-unavailable.js")}`, browser: null, default: `./${directory}/loader.mjs` };
}

async function sourceInputs(rootDir, registry, files) {
  const packageDir = path.join(rootDir, "packages/safe-fs");
  const values = {};
  for (const key of ["source", "loader", "declaration"]) {
    values[key] = await readBounded(files, path.join(packageDir, registry[key]), 262144);
  }
  return values;
}

function runCompiler(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"] });
    const chunks = { stdout: [], stderr: [] };
    let size = 0;
    let failure;
    const fail = error => { failure ??= error; child.kill("SIGKILL"); };
    const timer = setTimeout(() => fail(new Error("native compiler timed out")), 30000);
    timer.unref();
    for (const channel of ["stdout", "stderr"]) child[channel].on("data", chunk => {
      size += chunk.length;
      if (size > 65536) fail(new Error("native compiler output exceeded its limit"));
      else chunks[channel].push(chunk);
    });
    child.once("error", error => { failure = error; });
    child.once("close", code => {
      clearTimeout(timer);
      const result = Object.fromEntries(Object.entries(chunks).map(([key, value]) => [key, Buffer.concat(value).toString("utf8")]));
      if (failure) reject(failure);
      else if (code !== 0) reject(new Error(`native compiler failed (${code}): ${result.stderr}`));
      else resolve(result);
    });
  });
}

async function publishFiles(files, directory, entries, registry) {
  await inspectPath(files, directory, true);
  const expected = new Set(entries.map(entry => entry.name));
  const registered = new Set(registry.targets.map(target => `${targetName(target)}.node`));
  const existing = await files.readdir(directory);
  for (const name of existing) assert.ok(expected.has(name) || registered.has(name), `unexpected native output: ${name}`);
  for (const name of new Set([...existing, ...expected])) {
    const filename = path.join(directory, name);
    try {
      const stat = await files.lstat(filename);
      assert.ok(stat.isFile() && !stat.isSymbolicLink(), "native output is not a regular file");
    } catch (error) { if (error?.code !== "ENOENT") throw error; }
  }
  for (const name of existing) if (!expected.has(name)) await files.unlink(path.join(directory, name));
  for (const entry of entries) await files.writeFile(path.join(directory, entry.name), entry.contents);
}

export async function buildNativeAssets({ rootDir, files = filesystem, host, headers, fuseHeaders = process.env.SAFE_FS_FUSE_HEADERS ?? "/usr/include/fuse3", compile = runCompiler, portable = false }) {
  assert.equal(typeof portable, "boolean", "portable asset mode must be boolean");
  const registry = await readNativeRegistry({ rootDir, files });
  const inputs = await sourceInputs(rootDir, registry, files);
  const packageDir = path.join(rootDir, "packages/safe-fs");
  const dist = path.join(packageDir, "dist");
  await inspectPath(files, dist, true);
  if (!portable && host === undefined) {
    const report = process.platform === "linux" ? process.report?.getReport() : undefined;
    const libcVersion = report?.header?.glibcVersionRuntime;
    const interpreter = `/lib/ld-musl-${process.arch === "x64" ? "x86_64" : "aarch64"}.so.1`;
    const musl = Array.isArray(report?.sharedObjects) && report.sharedObjects.includes(interpreter);
    host = { platform: process.platform, arch: process.arch,
      libc: libcVersion !== undefined && !musl ? "glibc" : libcVersion === undefined && musl ? "musl" : undefined,
      libcVersion, kernelRelease: process.platform === "darwin" ? release() : undefined };
  }
  const targets = portable ? [] : registry.targets.filter(target => supported(target, host));
  assert.ok(targets.length <= 1, "ambiguous native target");
  const manifest = { version: 1, napi: registry.napi, maxBinaryBytes: registry.maxBinaryBytes, targets: [], build: {
    sourceSha256: digest(inputs.source), loaderSha256: digest(inputs.loader), declarationSha256: digest(inputs.declaration),
  } };
  const entries = [{ name: "loader.mjs", contents: inputs.loader }, { name: "loader.d.ts", contents: inputs.declaration }];
  let retained;
  if (!portable) {
    let previousBytes;
    try { previousBytes = await readBounded(files, path.join(dist, registry.directory, "manifest.json"), 16384); }
    catch (error) { if (error?.code !== "ENOENT") throw error; }
    if (previousBytes !== undefined) {
      const previous = JSON.parse(previousBytes.toString("utf8"));
      if (["source", "loader", "declaration"].every(key => previous.build?.[`${key}Sha256`] === digest(inputs[key]))) {
        retained = await readBuiltNativeAssets({ rootDir, files });
      } else {
        assert.ok(Array.isArray(previous.targets) && previous.targets.every(target => targets.some(current => targetName(current) === targetName(target))),
          "foreign native assets must be rebuilt after source changes");
      }
    }
  }
  if (targets.length > 0) {
    headers ??= { directory: require("node-api-headers").include_dir, version: require("node-api-headers/package.json").version };
    assert.ok(typeof headers.version === "string" && headers.version.length <= 32);
    const headerFiles = {};
    const includedHeaders = headerNames.map(name => [name, headers.directory]);
    if (targets[0].platform === "linux") {
      for (const name of ["fuse_lowlevel.h", "fuse_common.h", "fuse_opt.h", "fuse_log.h"]) includedHeaders.push([name, fuseHeaders]);
      try {
        await files.lstat(path.join(fuseHeaders, "libfuse_config.h"));
        includedHeaders.push(["libfuse_config.h", fuseHeaders]);
      } catch (error) { if (error?.code !== "ENOENT") throw error; }
    }
    for (const [name, directory] of includedHeaders) {
      const bytes = await readBounded(files, path.join(directory, name), 262144);
      headerFiles[name] = { size: bytes.length, sha256: digest(bytes) };
    }
    const build = { headers: { version: headers.version, files: headerFiles }, compiler: undefined };
    const compilerPath = await files.realpath("/usr/bin/cc");
    const compilerBytes = await readBounded(files, compilerPath, 16777216);
    const staging = await files.mkdtemp(path.join(dist, ".native-build-"));
    let failed = false;
    let failure;
    try {
      const options = { cwd: packageDir, env: { PATH: "/usr/bin:/bin", LC_ALL: "C", LANG: "C", TMPDIR: staging } };
      const version = await compile(compilerPath, ["--version"], options);
      assert.ok(typeof version.stdout === "string" && version.stdout.length <= 4096);
      build.compiler = { path: "/usr/bin/cc", sha256: digest(compilerBytes), version: version.stdout };
      const target = targets[0];
      const name = `${targetName(target)}.node`;
      const output = path.join(staging, name);
      const link = target.platform === "darwin"
        ? ["-bundle", "-undefined", "dynamic_lookup", "-mmacosx-version-min=13.0", "-arch", target.arch === "x64" ? "x86_64" : "arm64"]
        : ["-shared", "-B/usr/bin/", "-pthread", "-I" + fuseHeaders];
      await compile(compilerPath, ["-std=c11", "-O2", "-Wall", "-Wextra", "-Werror", "-fPIC", ...link,
        "-D_FILE_OFFSET_BITS=64", `-DNAPI_VERSION=${registry.napi}`, `-I${headers.directory}`, path.join(packageDir, registry.source), "-o", output, ...(target.platform === "linux" ? ["-ldl"] : [])], options);
      const contents = await readBounded(files, output, registry.maxBinaryBytes);
      assert.ok(contents.length > 0, "empty native compiler output");
      validateNativeBinary(contents, target);
      manifest.targets.push({ ...target, size: contents.length, sha256: digest(contents), build });
      entries.push({ name, contents });
      for (const [name, directory] of includedHeaders) assert.equal(digest(await readBounded(files, path.join(directory, name), 262144)), headerFiles[name].sha256, "native header changed during compilation");
      const current = await sourceInputs(rootDir, registry, files);
      for (const key of ["source", "loader", "declaration"]) assert.ok(current[key].equals(inputs[key]), "native source changed during compilation");
      assert.equal(digest(await readBounded(files, compilerPath, 16777216)), build.compiler.sha256, "native compiler changed during compilation");
    } catch (error) {
      failed = true;
      failure = error;
    }
    try { await files.rm(staging, { recursive: true }); } catch (error) { if (!failed) throw error; }
    if (failed) throw failure;
  }
  for (const target of retained?.manifest.targets ?? []) {
    if (targets.some(current => targetName(current) === targetName(target))) continue;
    manifest.targets.push(target);
    entries.push(retained.entries.find(entry => entry.name === `${targetName(target)}.node`));
  }
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + "\n");
  assert.ok(manifestBytes.length <= 16384, "native manifest exceeds its byte limit");
  entries.push({ name: "manifest.json", contents: manifestBytes });
  const directory = path.join(dist, registry.directory);
  const finalInputs = await sourceInputs(rootDir, registry, files);
  for (const key of ["source", "loader", "declaration"]) assert.ok(finalInputs[key].equals(inputs[key]), "native source changed during compilation");
  await publishFiles(files, directory, entries, registry);
  const packageFile = path.join(dist, "package.json");
  const packageJson = JSON.parse((await readBounded(files, packageFile, 65536)).toString("utf8"));
  packageJson.imports = { ...packageJson.imports, [registry.specifier]: nativeImportMapping(registry) };
  await files.writeFile(packageFile, JSON.stringify(packageJson, null, 2) + "\n");
  return { registry, directory, manifest };
}

export async function readBuiltNativeAssets({ rootDir, files = filesystem, directory = undefined }) {
  const registry = await readNativeRegistry({ rootDir, files });
  const inputs = await sourceInputs(rootDir, registry, files);
  directory ??= path.join(rootDir, "packages/safe-fs/dist", registry.directory);
  const manifestBytes = await readBounded(files, path.join(directory, "manifest.json"), 16384);
  const manifest = JSON.parse(manifestBytes.toString("utf8"));
  assert.equal(manifest.version, 1);
  assert.equal(manifest.napi, registry.napi);
  assert.equal(manifest.maxBinaryBytes, registry.maxBinaryBytes);
  assert.ok(Array.isArray(manifest.targets) && manifest.targets.length <= registry.targets.length);
  for (const key of ["source", "loader", "declaration"]) assert.equal(manifest.build?.[`${key}Sha256`], digest(inputs[key]), "native source binding differs");
  const entries = [{ name: "manifest.json", contents: manifestBytes }];
  for (const [name, key] of [["loader.mjs", "loader"], ["loader.d.ts", "declaration"]]) {
    const contents = await readBounded(files, path.join(directory, name), 262144);
    assert.ok(contents.equals(inputs[key]), "native loader or declaration differs");
    entries.push({ name, contents });
  }
  const names = new Set(entries.map(entry => entry.name));
  for (const target of manifest.targets) {
    const name = `${targetName(target)}.node`;
    const declared = registry.targets.find(value => targetName(value) === targetName(target));
    assert.ok(declared && declared.minimumLibc === target.minimumLibc && declared.minimumOS === target.minimumOS && !names.has(name), "undeclared native target");
    names.add(name);
    assert.ok(Number.isSafeInteger(target.size) && target.size > 0 && target.size <= registry.maxBinaryBytes);
    const contents = await readBounded(files, path.join(directory, name), registry.maxBinaryBytes);
    assert.equal(contents.length, target.size, "native binary size differs");
    assert.equal(digest(contents), target.sha256, "native binary digest differs");
    validateNativeBinary(contents, target);
    entries.push({ name, contents });
  }
  for (const name of await files.readdir(directory)) assert.ok(names.has(name), "unexpected native asset");
  return { registry, directory, manifest, entries };
}

export async function copyNativeAssets({ rootDir, outDir, files = filesystem }) {
  const artifact = await readBuiltNativeAssets({ rootDir, files });
  const directory = path.join(outDir, artifact.registry.directory);
  await publishFiles(files, directory, artifact.entries, artifact.registry);
  return { registry: artifact.registry, directory, manifest: artifact.manifest };
}

export async function mergeNativeAssets({ rootDir, fromDir, files = filesystem }) {
  const current = await readBuiltNativeAssets({ rootDir, files });
  const incoming = await readBuiltNativeAssets({ rootDir, files, directory: fromDir });
  assert.deepEqual(incoming.manifest.build, current.manifest.build, "native source binding differs");
  const targets = new Map(current.manifest.targets.map(target => [targetName(target), target]));
  const entries = new Map(current.entries.map(entry => [entry.name, entry]));
  for (const target of incoming.manifest.targets) {
    const name = targetName(target);
    const previous = targets.get(name);
    if (previous) assert.equal(previous.sha256, target.sha256, "conflicting native target assets");
    else {
      targets.set(name, target);
      entries.set(`${name}.node`, incoming.entries.find(entry => entry.name === `${name}.node`));
    }
  }
  const manifest = { ...current.manifest, targets: [...targets.values()] };
  const contents = Buffer.from(JSON.stringify(manifest, null, 2) + "\n");
  assert.ok(contents.length <= 16384, "native manifest exceeds its byte limit");
  entries.set("manifest.json", { name: "manifest.json", contents });
  const inputs = await sourceInputs(rootDir, current.registry, files);
  for (const key of ["source", "loader", "declaration"]) assert.equal(digest(inputs[key]), manifest.build[`${key}Sha256`], "native source changed during merge");
  await publishFiles(files, current.directory, [...entries.values()], current.registry);
  return { registry: current.registry, directory: current.directory, manifest };
}

export function parseNativeAssetArguments(args) {
  assert.ok(Array.isArray(args), "native asset arguments must be an array");
  if (args.length === 2 && args[0] === "--merge") {
    assert.ok(typeof args[1] === "string" && args[1].length > 0 && !args[1].includes("\0"), "invalid native merge directory");
    return { fromDir: path.resolve(args[1]) };
  }
  assert.ok(args.length === 0 || (args.length === 1 && args[0] === "--portable"), "unsupported native asset arguments");
  return { portable: args.length === 1 };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rootDir = fileURLToPath(new URL("../../../", import.meta.url));
  const options = parseNativeAssetArguments(process.argv.slice(2));
  const result = options.fromDir === undefined
    ? await buildNativeAssets({ rootDir, ...options })
    : await mergeNativeAssets({ rootDir, ...options });
  console.log(JSON.stringify({ nativeAssets: result.directory, targets: result.manifest.targets.map(targetName) }));
}
