import assert from "node:assert/strict";
import * as fs from "node:fs";
import { assertLiteralInputPath, readRegularInput } from "./typecheck-integration-inputs.mjs";

const nativeData = "tests/commands/regex-execution/continuation/artifacts/native";

function validatePath(path, prefix, file) {
  assertLiteralInputPath(path);
  const segments = path.split("/");
  assert.ok(path.startsWith(`${prefix}/`) && segments.length >= 3, `boundary is too broad: ${path}`);
  if (file) assert.ok(path.endsWith(file), `unexpected boundary file type: ${path}`);
}

export function validateBoundaries(boundaries) {
  assert.equal(boundaries.version, 1, "unsupported integration boundary version");
  assert.ok(Array.isArray(boundaries.heldSourceFiles));
  assert.ok(Array.isArray(boundaries.heldEvidenceDirectories));
  assert.ok(Array.isArray(boundaries.fixtureDirectories));
  for (const path of boundaries.heldSourceFiles) {
    validatePath(path, "src");
    assert.ok(path.endsWith(".ts") || path.endsWith(".md"), `unexpected held source file type: ${path}`);
  }
  for (const path of boundaries.heldEvidenceDirectories) validatePath(path, path.startsWith("src/") ? "src" : "tests");
  for (const fixture of boundaries.fixtureDirectories) {
    validatePath(fixture.path, "tests");
  }
  const paths = integrationExclusions(boundaries);
  assert.equal(new Set(paths).size, paths.length, "duplicate integration boundary");
  return boundaries;
}

export function loadBoundaries(root, fileSystem = fs) {
  const boundaries = validateBoundaries(JSON.parse(readRegularInput(root, "integration-boundaries.json", 300000, fileSystem).toString("utf8")));
  return boundaries;
}

export function integrationExclusions(boundaries) {
  return [...boundaries.heldSourceFiles, ...boundaries.heldEvidenceDirectories, ...boundaries.fixtureDirectories.map(fixture => fixture.path)];
}

export function discoverTests(root, boundaries, fileSystem = fs) {
  // SafeFS runs its backend suites in its own package. Keep Shell/FUSE integration here.
  const directories = [nativeData, "tests/fs", ...boundaries.heldEvidenceDirectories, ...boundaries.fixtureDirectories.map(fixture => fixture.path)];
  const files = fileSystem.globSync(["tests/**/*.test.ts", "src/commands/op/op.test.ts"], {
    cwd: root,
    exclude: path => directories.some(directory => path === directory || path.startsWith(`${directory}/`)),
  // glob exclusion prunes directories; filter the historical Git audit after discovery.
  }).filter(path => path !== "tests/commands/structured-stress/jq-42-independent-review/evidence.test.ts").sort();
  assert.ok(files.length > 0, "No test files found");
  return files;
}

export function readTypecheckInventories(root, boundaries, fileSystem = fs) {
  const directory = "tests/plugins/qualified-current-release";
  const [captured, staged, inventory] = ["captured-types.json", "staged-types.json", "inventory.json"].map(name =>
    JSON.parse(readRegularInput(root, `${directory}/${name}`, 300000, fileSystem, boundaries)));
  return { captured, staged, inventory, paths: [
    ...captured.entries.map(entry => entry.path),
    ...staged.entries.map(entry => entry.path),
    ...inventory.entries.filter(entry => ["frozen-evidence", "frozen-oracle"].includes(entry.classification)).map(entry => entry.path),
  ] };
}

export function lintExclusions(root, boundaries, fileSystem = fs) {
  const config = JSON.parse(readRegularInput(root, "tsconfig.json", 300000, fileSystem, boundaries));
  const inventory = JSON.parse(readRegularInput(root, "integration-lint-inventory.json", 1048576, fileSystem, boundaries));
  const types = JSON.parse(readRegularInput(root, "integration-type-inputs.json", 100000, fileSystem, boundaries));
  const standalone = JSON.parse(readRegularInput(root, "tests/plugins/qualified-current-release/inventory.json", 300000, fileSystem, boundaries));
  const directories = [nativeData, ...boundaries.heldEvidenceDirectories, ...boundaries.fixtureDirectories.map(fixture => fixture.path)];
  const files = [
    ...config.exclude.filter(path => !["dist", "node_modules", ...directories].includes(path)),
    ...inventory.records.flatMap(record => [...record.members, ...record.symlinks ?? []].map(member => member.path)),
    ...types.cohorts.flatMap(cohort => cohort.entries.map(entry => entry.path)),
    ...standalone.entries.filter(entry => ["frozen-evidence", "frozen-oracle"].includes(entry.classification)).map(entry => entry.path),
  ];
  for (const path of files) assertLiteralInputPath(path);
  return { files: [...new Set(files)], directories };
}
