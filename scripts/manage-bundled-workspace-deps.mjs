import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
  existsSync,
  readdirSync
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runNpm } from "./npm-command.mjs";
import { rewriteModuleSpecifiers } from "./module-specifiers.mjs";
import { canonicalFs, publicFsSpecifier } from "../packages/package-lint/dist/bundle-policy.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const packagesDir = path.join(repoRoot, "packages");
const stampFileName = ".bundled-workspace-deps.json";
const compositionFileName = "composition.json";

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function findWorkspacePackageDir(packageName) {
  const { workspaces } = readJson(path.join(repoRoot, "package.json"));
  for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    if (!workspaces.includes("packages/*") && !workspaces.includes(`packages/${entry.name}`)) {
      continue;
    }

    const packageJsonPath = path.join(packagesDir, entry.name, "package.json");
    if (!existsSync(packageJsonPath)) {
      continue;
    }

    const packageJson = readJson(packageJsonPath);
    if (packageJson.name === packageName) {
      return path.dirname(packageJsonPath);
    }
  }

  return undefined;
}

function dependencyTargetDir(packageDir, dependencyName) {
  return path.join(packageDir, "node_modules", ...dependencyName.split("/"));
}

function dependencyParentDir(packageDir, dependencyName) {
  return path.dirname(dependencyTargetDir(packageDir, dependencyName));
}

function resolveInstalledDependencyDir(requestingDir, dependencyName, fileSystem) {
  let currentDir = requestingDir;
  while (true) {
    const candidate = dependencyTargetDir(currentDir, dependencyName);
    if (fileSystem.existsSync(path.join(candidate, "package.json"))) {
      return candidate;
    }
    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) {
      return undefined;
    }
    currentDir = parentDir;
  }
}

export function collectInstalledDependencyTree(
  packageDir,
  dependencyName,
  fileSystem = { existsSync, readFileSync }
) {
  const rootDependencyDir = resolveInstalledDependencyDir(packageDir, dependencyName, fileSystem);
  if (rootDependencyDir === undefined) {
    throw new Error(`Bundled dependency is not installed: ${dependencyName}`);
  }

  const dependencies = [];
  const pending = [{ name: dependencyName, sourceDir: rootDependencyDir }];
  const visited = new Set();
  while (pending.length > 0) {
    const dependency = pending.shift();
    if (visited.has(dependency.sourceDir)) {
      continue;
    }
    visited.add(dependency.sourceDir);
    // Nested packages copy with their parent; still visit their hoisted dependencies.
    if (!dependencies.some(parent => dependency.sourceDir.startsWith(parent.sourceDir + path.sep))) {
      dependencies.push(dependency);
    }

    const manifest = JSON.parse(
      fileSystem.readFileSync(path.join(dependency.sourceDir, "package.json"), "utf8")
    );
    const runtimeDependencies = {
      ...manifest.dependencies,
      ...manifest.optionalDependencies
    };
    for (const transitiveName of Object.keys(runtimeDependencies)) {
      const sourceDir = resolveInstalledDependencyDir(
        dependency.sourceDir,
        transitiveName,
        fileSystem
      );
      if (sourceDir !== undefined) {
        pending.push({ name: transitiveName, sourceDir });
      }
    }
  }
  return dependencies;
}

function ensureRemoved(targetPath) {
  rmSync(targetPath, { recursive: true, force: true });
}

function inferInstalledPackageName(packageDir) {
  const packageName = path.basename(packageDir);
  const scope = path.basename(path.dirname(packageDir));
  return scope.startsWith("@") ? `${scope}/${packageName}` : packageName;
}

function resolveWorkspaceCompositionPackage(packageName) {
  const workspaceDir = findWorkspacePackageDir(packageName);
  if (workspaceDir === undefined) {
    return undefined;
  }

  const manifest = readJson(path.join(workspaceDir, "package.json"));
  return {
    name: packageName,
    version: manifest.version,
    license: manifest.license
  };
}

function readCompositionPackage(packageDir, fileSystem, resolvePackageIdentity) {
  const manifest = JSON.parse(
    fileSystem.readFileSync(path.join(packageDir, "package.json"), "utf8")
  );
  const recoveredIdentity =
    typeof manifest.name === "string" && typeof manifest.version === "string"
      ? undefined
      : resolvePackageIdentity(inferInstalledPackageName(packageDir));
  const compositionPackage = {
    name: manifest.name ?? recoveredIdentity?.name,
    version: manifest.version ?? recoveredIdentity?.version,
    license: manifest.license ?? recoveredIdentity?.license
  };
  for (const field of ["name", "version", "license"]) {
    if (
      typeof compositionPackage[field] !== "string" ||
      compositionPackage[field].length === 0
    ) {
      throw new Error(`Bundled package ${packageDir} must declare a non-empty ${field}.`);
    }
  }

  return compositionPackage;
}

function listInstalledPackageDirs(nodeModulesDir, fileSystem) {
  if (!fileSystem.existsSync(nodeModulesDir)) {
    return [];
  }

  const packageDirs = [];
  for (const entry of fileSystem.readdirSync(nodeModulesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    if (entry.name.startsWith(".")) {
      continue;
    }

    const entryDir = path.join(nodeModulesDir, entry.name);
    if (!entry.name.startsWith("@")) {
      packageDirs.push(entryDir);
      continue;
    }

    for (const scopedEntry of fileSystem.readdirSync(entryDir, { withFileTypes: true })) {
      if (scopedEntry.isDirectory()) {
        packageDirs.push(path.join(entryDir, scopedEntry.name));
      }
    }
  }

  return packageDirs;
}

function compareCompositionPackages(left, right) {
  for (const field of ["name", "version", "license"]) {
    if (left[field] < right[field]) {
      return -1;
    }
    if (left[field] > right[field]) {
      return 1;
    }
  }
  return 0;
}

export function createBundledCompositionManifest(
  packageDir,
  bundledDirs,
  fileSystem = { existsSync, readFileSync, readdirSync },
  resolvePackageIdentity = resolveWorkspaceCompositionPackage
) {
  const packages = new Map();

  function visit(currentPackageDir, dependencyDirs) {
    const entry = readCompositionPackage(
      currentPackageDir,
      fileSystem,
      resolvePackageIdentity
    );
    packages.set(`${entry.name}\0${entry.version}\0${entry.license}`, entry);
    for (const dependencyDir of dependencyDirs) {
      visit(dependencyDir, listInstalledPackageDirs(
        path.join(dependencyDir, "node_modules"),
        fileSystem
      ));
    }
  }

  visit(packageDir, bundledDirs);

  return {
    schemaVersion: 1,
    packages: [...packages.values()].sort(compareCompositionPackages)
  };
}

export function localizeBundledDependencySpecifiers(manifest, dependencyNames) {
  const localized = structuredClone(manifest);
  for (const field of ["dependencies", "optionalDependencies"]) {
    const dependencies = localized[field];
    if (!isObject(dependencies)) continue;
    for (const name of dependencyNames) {
      if (Object.hasOwn(dependencies, name)) {
        dependencies[name] = `file:./node_modules/${name}`;
      }
    }
  }
  return localized;
}

// Registry clients resolve dependencies before extracting the tarball. Its local
// bundle references belong in the packed manifest only, not registry metadata.
export function omitLocalBundledDependencySpecifiers(manifest, dependencyNames) {
  const published = structuredClone(manifest);
  const omitted = new Set();
  for (const field of ["dependencies", "optionalDependencies"]) {
    const dependencies = published[field];
    if (!isObject(dependencies)) continue;
    for (const name of dependencyNames) {
      if (dependencies[name] === `file:./node_modules/${name}`) {
        delete dependencies[name];
        omitted.add(name);
      }
    }
    if (Object.keys(dependencies).length === 0) delete published[field];
  }
  // npm synthesizes wildcard dependencies for names left in either bundle list.
  for (const field of ["bundleDependencies", "bundledDependencies"]) {
    if (!Array.isArray(published[field])) continue;
    published[field] = published[field].filter((name) => !omitted.has(name));
    if (published[field].length === 0) delete published[field];
  }
  return published;
}

export function sanitizeBundledWorkspaceManifest(manifest, bundledDependencyNames) {
  const sanitized = structuredClone(manifest);
  const dependencyFields = ["dependencies", "optionalDependencies", "peerDependencies"];

  for (const field of dependencyFields) {
    const dependencies = sanitized[field];
    if (!isObject(dependencies)) {
      continue;
    }

    for (const dependencyName of bundledDependencyNames) {
      delete dependencies[dependencyName];
    }

    if (Object.keys(dependencies).length === 0) {
      delete sanitized[field];
    }
  }

  for (const field of ["bundleDependencies", "bundledDependencies"]) {
    if (!Array.isArray(sanitized[field])) {
      continue;
    }

    const kept = sanitized[field].filter(
      (dependencyName) =>
        typeof dependencyName !== "string" || !bundledDependencyNames.has(dependencyName)
    );

    if (kept.length === 0) {
      delete sanitized[field];
    } else {
      sanitized[field] = kept;
    }
  }

  return sanitized;
}

export function anonymizeBundledWorkspaceManifest(manifest) {
  if (manifest.private !== true) {
    return manifest;
  }
  const anonymized = structuredClone(manifest);
  delete anonymized.name;
  delete anonymized.version;
  return anonymized;
}

function anonymizeExtractedManifest(packageDir, targetDir) {
  const packageJsonPath = path.join(targetDir, "package.json");
  assertSafeBundledPath(packageDir, packageJsonPath);
  const manifest = readJson(packageJsonPath);
  const anonymized = anonymizeBundledWorkspaceManifest(manifest);
  writeFileSync(packageJsonPath, `${JSON.stringify(anonymized, null, 2)}\n`, "utf8");
}

function sanitizeExtractedManifest(packageDir, targetDir, bundledDependencyNames) {
  const packageJsonPath = path.join(targetDir, "package.json");
  assertSafeBundledPath(packageDir, packageJsonPath);
  const manifest = readJson(packageJsonPath);
  const sanitized = sanitizeBundledWorkspaceManifest(manifest, bundledDependencyNames);
  // Keep nested bundle declarations so npm packs their files. npm ci cannot
  // validate their relative file specifiers inside an optional parent bundle.
  for (const nestedDir of listInstalledPackageDirs(
    path.join(targetDir, "node_modules"), { existsSync, readdirSync }
  )) {
    const name = inferInstalledPackageName(nestedDir);
    for (const field of ["dependencies", "optionalDependencies"]) {
      if (sanitized[field]?.[name] === `file:./node_modules/${name}`) {
        sanitized[field][name] = "*";
      }
    }
  }
  writeFileSync(packageJsonPath, `${JSON.stringify(sanitized, null, 2)}\n`, "utf8");
}

export function assertSafeBundledPath(
  packageDir,
  targetPath,
  fileSystem = { existsSync, realpathSync }
) {
  let existingPath = targetPath;
  while (!fileSystem.existsSync(existingPath)) {
    const parentPath = path.dirname(existingPath);
    if (parentPath === existingPath) {
      throw new Error("Bundled dependency output must remain inside the package directory.");
    }
    existingPath = parentPath;
  }

  const canonicalPackageDir = fileSystem.realpathSync(packageDir);
  const canonicalTargetPath = fileSystem.realpathSync(existingPath);
  const relativePath = path.relative(canonicalPackageDir, canonicalTargetPath);
  if (
    relativePath === ".." ||
    relativePath.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativePath)
  ) {
    throw new Error("Bundled dependency output must remain inside the package directory.");
  }
}

export function restoreGeneratedFiles(
  packageDir,
  generatedFiles,
  fileSystem = { existsSync, realpathSync, rmSync, writeFileSync }
) {
  for (const generatedFile of generatedFiles) {
    const generatedPath = typeof generatedFile === "string" ? generatedFile : generatedFile.path;
    assertSafeBundledPath(packageDir, generatedPath, fileSystem);
    if (typeof generatedFile === "object" && generatedFile.originalContent !== null) {
      fileSystem.writeFileSync(generatedPath, generatedFile.originalContent, "utf8");
    } else {
      fileSystem.rmSync(generatedPath, { recursive: true, force: true });
    }
  }
}

export function externalizeBundledFilesystem(directory, version, files = { readdirSync, readFileSync, writeFileSync, rmSync }) {
  for (const entry of files.readdirSync(directory, { withFileTypes: true })) {
    const filename = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      const name = inferInstalledPackageName(filename);
      if (path.basename(path.dirname(directory)) === "node_modules" && publicFsSpecifier(name))
        files.rmSync(filename, { recursive: true, force: true });
      else externalizeBundledFilesystem(filename, version, files);
    }
    else if (entry.isFile() && entry.name === "package.json") {
      const manifest = JSON.parse(files.readFileSync(filename, "utf8"));
      for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
        for (const name of Object.keys(manifest[field] ?? {})) {
          if (!publicFsSpecifier(name)) continue;
          delete manifest[field][name];
          manifest[field][canonicalFs.specifier] = version;
        }
      }
      for (const field of ["bundleDependencies", "bundledDependencies"]) {
        if (Array.isArray(manifest[field])) manifest[field] = manifest[field].filter(name => !publicFsSpecifier(name));
      }
      files.writeFileSync(filename, JSON.stringify(manifest, null, 2) + "\n");
    } else if (entry.isFile() && [".js", ".mjs", ".cjs", ".ts", ".mts", ".cts"].some(extension => filename.endsWith(extension))) {
      const source = files.readFileSync(filename, "utf8");
      const rewritten = rewriteModuleSpecifiers(filename, source, (specifier, kind) =>
        kind === "module" ? publicFsSpecifier(specifier) ?? specifier : specifier);
      if (rewritten !== source) files.writeFileSync(filename, rewritten);
    }
  }
}

function prepare(packageDir, dependencyNames, localSpecifiers = false) {
  const tempDir = path.join(os.tmpdir(), `poe-code-bundled-workspace-deps-${process.pid}`);
  ensureRemoved(tempDir);
  mkdirSync(tempDir, { recursive: true });

  const bundledDirs = [];
  const bundledWorkspaceDirs = [];
  const bundledDependencyNames = new Set(dependencyNames);
  const filesystemPeer = readJson(path.join(packageDir, "package.json")).peerDependencies?.[canonicalFs.specifier];

  for (const dependencyName of dependencyNames) {
    const workspaceDir = findWorkspacePackageDir(dependencyName);
    if (workspaceDir === undefined) {
      const installedDirs = copyInstalledDependencyTree(packageDir, dependencyName, filesystemPeer);
      for (const targetDir of installedDirs) {
        sanitizeExtractedManifest(packageDir, targetDir, bundledDependencyNames);
      }
      bundledDirs.push(...installedDirs);
      continue;
    }
    const packOutput = runNpm(
      ["pack", workspaceDir, "--json", "--pack-destination", tempDir, "--dry-run=false"],
      {
        cwd: repoRoot,
        encoding: "utf8"
      }
    );
    const [{ filename }] = JSON.parse(packOutput);
    const tarballPath = path.join(tempDir, filename);
    const parentDir = dependencyParentDir(packageDir, dependencyName);
    const targetDir = dependencyTargetDir(packageDir, dependencyName);
    const extractedDir = path.join(parentDir, "package");

    assertSafeBundledPath(packageDir, parentDir);
    assertSafeBundledPath(packageDir, targetDir);
    assertSafeBundledPath(packageDir, extractedDir);
    mkdirSync(parentDir, { recursive: true });
    ensureRemoved(targetDir);
    ensureRemoved(extractedDir);
    execFileSync("tar", ["-xzf", tarballPath, "-C", parentDir], { cwd: repoRoot });
    renameSync(extractedDir, targetDir);
    sanitizeExtractedManifest(packageDir, targetDir, bundledDependencyNames);
    if (filesystemPeer) externalizeBundledFilesystem(targetDir, filesystemPeer);
    bundledDirs.push(targetDir);
    bundledWorkspaceDirs.push(targetDir);
  }

  const stampPath = path.join(packageDir, stampFileName);
  const compositionPaths = [
    path.join(packageDir, compositionFileName),
    path.join(packageDir, "dist", compositionFileName)
  ];
  const manifestPath = path.join(packageDir, "package.json");
  const manifestContent = readFileSync(manifestPath, "utf8");
  const generatedFiles = compositionPaths.map((generatedPath) => ({
    path: generatedPath,
    originalContent: existsSync(generatedPath) ? readFileSync(generatedPath, "utf8") : null
  }));
  generatedFiles.push({ path: manifestPath, originalContent: manifestContent });
  assertSafeBundledPath(packageDir, stampPath);
  const compositionContent = `${JSON.stringify(
    createBundledCompositionManifest(packageDir, bundledDirs),
    null,
    2
  )}\n`;
  for (const compositionPath of compositionPaths) {
    assertSafeBundledPath(packageDir, compositionPath);
    writeFileSync(compositionPath, compositionContent, "utf8");
  }
  for (const bundledWorkspaceDir of bundledWorkspaceDirs) {
    anonymizeExtractedManifest(packageDir, bundledWorkspaceDir);
  }
  if (!localSpecifiers) {
    // Keep the prepared closure inside the shipped runtime. Registry clients must
    // not resolve its private aliases before extracting these bundled files.
    const runtimeDirs = [];
    for (const bundledDir of new Set(bundledDirs)) {
      const destination = path.join(packageDir, "dist", path.relative(packageDir, bundledDir));
      assertSafeBundledPath(packageDir, destination);
      mkdirSync(path.dirname(destination), { recursive: true });
      renameSync(bundledDir, destination);
      runtimeDirs.push(destination);
      const parent = path.dirname(bundledDir);
      if (readdirSync(parent).length === 0) ensureRemoved(parent);
    }
    bundledDirs.splice(0, bundledDirs.length, ...runtimeDirs);
    writeFileSync(manifestPath, `${JSON.stringify(
      sanitizeBundledWorkspaceManifest(JSON.parse(manifestContent), bundledDependencyNames),
      null, 2
    )}\n`, "utf8");
  }
  writeFileSync(
    stampPath,
    JSON.stringify({ bundledDirs, generatedFiles }, null, 2) + "\n",
    "utf8"
  );
  if (localSpecifiers) {
    // Bundled private names must resolve to these shipped files, never a registry namesake.
    writeFileSync(manifestPath, `${JSON.stringify(
      localizeBundledDependencySpecifiers(JSON.parse(manifestContent), dependencyNames),
      null, 2
    )}\n`, "utf8");
  }
  ensureRemoved(tempDir);
}

function copyInstalledDependencyTree(packageDir, dependencyName, filesystemPeer) {
  return collectInstalledDependencyTree(repoRoot, dependencyName)
    .filter(({ name }) => !filesystemPeer || !publicFsSpecifier(name))
    .map(({ name, sourceDir }) => {
      const parentDir = dependencyParentDir(packageDir, name);
      const targetDir = dependencyTargetDir(packageDir, name);
      assertSafeBundledPath(packageDir, parentDir);
      assertSafeBundledPath(packageDir, targetDir);
      mkdirSync(parentDir, { recursive: true });
      ensureRemoved(targetDir);
      cpSync(sourceDir, targetDir, { recursive: true, dereference: true });
      if (filesystemPeer) externalizeBundledFilesystem(targetDir, filesystemPeer);
      return targetDir;
    });
}

function cleanup(packageDir) {
  const stampPath = path.join(packageDir, stampFileName);
  if (!existsSync(stampPath)) {
    return;
  }

  assertSafeBundledPath(packageDir, stampPath);
  const { bundledDirs, generatedFiles = [] } = readJson(stampPath);
  for (const bundledDir of bundledDirs) {
    assertSafeBundledPath(packageDir, bundledDir);
    ensureRemoved(bundledDir);
    const parentDir = path.dirname(bundledDir);
    if (existsSync(parentDir) && readdirSync(parentDir).length === 0) {
      ensureRemoved(parentDir);
    }
  }

  for (const relativeDir of ["node_modules", "dist/node_modules"]) {
    const nodeModulesDir = path.join(packageDir, relativeDir);
    if (existsSync(nodeModulesDir) && readdirSync(nodeModulesDir).length === 0) {
      ensureRemoved(nodeModulesDir);
    }
  }

  restoreGeneratedFiles(packageDir, generatedFiles);

  ensureRemoved(stampPath);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, packageDirArg, ...dependencyNames] = process.argv.slice(2);

  if (!["prepare", "prepare-local", "cleanup", "cleanup-after-pack"].includes(mode)) {
    throw new Error('Expected a prepare or cleanup mode.');
  }

  if (typeof packageDirArg !== "string") {
    throw new Error("Expected a package directory argument.");
  }

  const packageDir = path.resolve(process.cwd(), packageDirArg);

  if (mode === "prepare" || mode === "prepare-local") {
    prepare(packageDir, dependencyNames, mode === "prepare-local");
  } else if (mode === "cleanup-after-pack" && process.env.npm_command === "publish") {
    // npm rereads this manifest after postpack. Keep private bundle requests
    // out of registry metadata; postpublish restores the source manifest.
    const manifestPath = path.join(packageDir, "package.json");
    assertSafeBundledPath(packageDir, manifestPath);
    writeFileSync(manifestPath, `${JSON.stringify(
      omitLocalBundledDependencySpecifiers(readJson(manifestPath), dependencyNames),
      null, 2
    )}\n`, "utf8");
  } else {
    cleanup(packageDir);
  }
}
