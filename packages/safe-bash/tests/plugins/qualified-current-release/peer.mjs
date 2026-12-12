import assert from "node:assert/strict";
import * as filesystem from "node:fs";
import { join, relative, resolve } from "node:path";

function regularBytes(io, path, limit = 16 * 1024 * 1024) {
  const stat = io.lstatSync(path);
  assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size <= limit, `Expected bounded regular file: ${path}`);
  assert.equal(io.realpathSync(path), resolve(path), `File redirects through a symlink: ${path}`);
  const bytes = io.readFileSync(path);
  assert.equal(bytes.length, stat.size, `File changed while reading: ${path}`);
  return bytes;
}

function conditionalTarget(entry, conditions) {
  if (typeof entry === "string" || entry === null) return entry;
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return undefined;
  for (const [condition, value] of Object.entries(entry)) {
    if (!conditions.includes(condition)) continue;
    const target = conditionalTarget(value, conditions);
    if (target !== undefined) return target;
  }
}

function validatePeerMetadata(candidate) {
  assert.ok(candidate && typeof candidate === "object" && !Array.isArray(candidate), "Expected package peer metadata in manifest and selected lock record");
  const peers = candidate.peerDependencies;
  assert.ok(peers && typeof peers === "object" && !Array.isArray(peers), "Expected peer dependency map");
  assert.ok(Object.keys(peers).every(name => name === "poe-code" || name === "yaml" || name === "@poe-platform/tesseract"), "Unknown peer dependency is outside the qualification profile");
  assert.equal(peers["poe-code"], ">=13.0.0", "Canonical published peer range must remain explicit");
  const metadata = Object.hasOwn(candidate, "peerDependenciesMeta") ? candidate.peerDependenciesMeta : {};
  assert.ok(metadata && typeof metadata === "object" && !Array.isArray(metadata), "Expected peer metadata map");
  for (const [name, entry] of Object.entries(metadata)) {
    assert.ok(Object.hasOwn(peers, name), `Orphan peer metadata: ${name}`);
    assert.ok(entry && typeof entry === "object" && !Array.isArray(entry), `Expected peer metadata record: ${name}`);
    if (name === "poe-code") {
      assert.deepEqual(entry, Object.hasOwn(entry, "optional") ? { optional: false } : {}, "Canonical peer must be required with valid metadata");
    } else {
      assert.deepEqual(entry, { optional: true }, "YAML and Tesseract peer metadata must explicitly declare optional true");
    }
  }
  if (Object.hasOwn(peers, "yaml")) {
    assert.equal(peers.yaml, "2.9.0", "YAML peer must retain the exact authorized pin");
    assert.deepEqual(metadata.yaml, { optional: true }, "YAML peer must be explicitly optional");
  }
  if (Object.hasOwn(peers, "@poe-platform/tesseract")) {
    assert.equal(peers["@poe-platform/tesseract"], "^0.1.0", "Tesseract peer must retain the authorized range");
    assert.deepEqual(metadata["@poe-platform/tesseract"], { optional: true }, "Tesseract peer must be explicitly optional");
  }
}

function validateLockedPeerMetadata(manifest, locked) {
  validatePeerMetadata(locked);
  assert.deepEqual(locked.peerDependencies, manifest.peerDependencies, "Locked peers differ from manifest");
  assert.deepEqual(locked.peerDependenciesMeta ?? {}, manifest.peerDependenciesMeta ?? {}, "Locked peer metadata differs from manifest");
}

export function resolvePeerProfile(root, io = filesystem) {
  root = io.realpathSync(root);
  const manifest = JSON.parse(regularBytes(io, join(root, "package.json")));
  validatePeerMetadata(manifest);
  const checkout = manifest.poeCode?.integration?.peerProfile === "checkout-root";
  const directory = checkout ? resolve(root, "../..") : io.realpathSync(join(root, "node_modules/poe-code"));
  const lockPath = join(checkout ? directory : root, "package-lock.json");
  const metadata = regularBytes(io, join(directory, "package.json"));
  const peer = JSON.parse(metadata), lock = JSON.parse(regularBytes(io, lockPath));
  validateLockedPeerMetadata(manifest, lock?.packages?.[checkout ? "packages/safe-bash" : ""]);
  assert.equal(peer.name, "poe-code");
  if (checkout) {
    assert.equal(relative(directory, root), "packages/safe-bash", "Checkout profile requires the integrated package location");
    assert.equal(manifest.private, true);
    assert.equal(manifest.devDependencies?.["poe-code"], "file:../..");
    assert.equal(peer.devDependencies?.["poe-code"], "file:.");
    assert.equal(lock.packages?.["packages/safe-bash"]?.devDependencies?.["poe-code"], "file:../..");
    assert.deepEqual(lock.packages?.["node_modules/poe-code"], { resolved: "", link: true });
    assert.equal(peer.exports?.["./safe-fs"]?.import, "./dist/shared/safe-js/safe-fs.js", "Public SafeFS must preserve shared SafeJS runtime identity");
    assert.ok(["./packages/safe-fs/dist/index.d.ts", "./dist/types/safe-fs/index.d.ts"].includes(conditionalTarget(peer.exports?.["./safe-fs"]?.types, ["node", "default"])), "Public SafeFS must select its canonical declaration entry");
    return { profile: "checkout-root", qualification: "integrated checkout; not published peer-range satisfaction", directory, metadata, peer, lock, lockPath, integrity: null };
  }
  const locked = lock.packages?.["node_modules/poe-code"];
  assert.equal(manifest.devDependencies?.["poe-code"], "13.0.0", "Release qualification requires the exact published development pin");
  assert.equal(peer.version, "13.0.0");
  assert.equal(locked?.version, peer.version);
  assert.equal(locked.resolved, "https://registry.npmjs.org/poe-code/-/poe-code-13.0.0.tgz");
  assert.match(locked.integrity, /^sha512-/u);
  return { profile: "registry-release", qualification: "published exact peer artifact required", directory, metadata, peer, lock, lockPath, integrity: locked.integrity };
}
