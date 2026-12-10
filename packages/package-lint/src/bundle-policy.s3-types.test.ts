import { expect, it } from "vitest";
import { findBundleIssues } from "./bundle-policy.js";
import { canonicalBundleFixture } from "./fixtures.js";

it("keeps s3-request declarations inside the public SafeFS package", () => {
  const { manifest, metafile, packed } = canonicalBundleFixture();
  expect(findBundleIssues(manifest, new Set(), metafile, packed)).toEqual([]);
  Object.assign(manifest.imports, { "#safe-fs-s3-request": { types: "./private.d.ts" } });
  metafile.canonicalTypes["dist/types/safe-fs/core.d.ts"].push("#safe-fs-s3-request");
  expect(findBundleIssues(manifest, new Set(), metafile, packed)).toContainEqual({
    external: "poe-code/safe-fs", reason: "private-canonical-import"
  });
  expect(findBundleIssues(manifest, new Set(), metafile, packed)).toContainEqual({
    external: "poe-code/safe-fs", reason: "noncanonical-types"
  });
});
