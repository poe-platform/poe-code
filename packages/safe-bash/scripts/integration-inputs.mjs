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
