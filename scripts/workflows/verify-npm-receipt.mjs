import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { setTimeout } from "node:timers/promises";

export async function verifyNpmReceipt(packed, sourceCommit) {
  assert.ok(sourceCommit, "Missing source commit");
  console.log(`${packed.name}@${packed.version}: waiting for the public npm metadata and tarball`);
  const url = "https://registry.npmjs.org/" + encodeURIComponent(packed.name) + "/" + packed.version;
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url);
    if (response.status === 404 && attempt < 360) { await setTimeout(10_000); continue; }
    assert.equal(response.status, 200, response.status === 404
      ? "npm accepted the upload, but its public receipt is still unavailable after one hour. Registry review may still be pending; do not republish or bump the version."
      : "npm receipt lookup failed");
    const receipt = await response.json();
    assert.equal(receipt.name, packed.name);
    assert.equal(receipt.version, packed.version);
    assert.equal(receipt.dist.integrity, packed.integrity);
    assert.equal(receipt.gitHead, sourceCommit);
    const tarball = new URL(receipt.dist.tarball);
    assert.equal(tarball.origin, "https://registry.npmjs.org");
    const archive = await fetch(tarball);
    if (archive.status === 404 && attempt < 360) { await setTimeout(10_000); continue; }
    assert.equal(archive.status, 200, archive.status === 404
      ? "npm accepted the upload, but its public tarball is still unavailable after one hour. Registry review may still be pending; do not republish or bump the version."
      : "npm tarball download failed");
    console.log(`${packed.name}@${packed.version}: public tarball available; downloading and hashing`);
    assert.ok(archive.body, "npm tarball response has no body");
    const hash = createHash("sha512");
    for await (const chunk of archive.body) hash.update(chunk);
    const integrity = "sha512-" + hash.digest("base64");
    assert.equal(integrity, packed.integrity, "Downloaded npm archive differs from the tested package");
    console.log(`${packed.name}@${packed.version}: downloaded tarball matches the published package`);
    return receipt;
  }
}
