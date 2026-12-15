import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncSshKeygen } from "../../src/commands/ssh/index.js";

const fixture = Buffer.from("b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZWQyNTUxOQAAACDAQnQ15i+Of1MklwnXBktlE+SVGw01achUlmXIqbadNQAAAJhj9MnVY/TJ1QAAAAtzc2gtZWQyNTUxOQAAACDAQnQ15i+Of1MklwnXBktlE+SVGw01achUlmXIqbadNQAAAEDE8qUZbd+l3PSotPkE2F+Q8poqkVf7xkyxlHW9sJjj8cBCdDXmL45/UySXCdcGS2UT5JUbDTVpyFSWZciptp01AAAAEmFsaWNlQGV4YW1wbGUudGVzdAECAw==", "base64");

// OpenSSH-generated fixture; only the private section's algorithm is changed.
test("synchronous SSH key parsing rejects a non-Ed25519 private section", () => {
  const raw = Buffer.from(fixture);
  raw.write("ssh-invalid", raw.lastIndexOf("ssh-ed25519"));
  const pem = Buffer.from(`-----BEGIN OPENSSH PRIVATE KEY-----\n${raw.toString("base64")}\n-----END OPENSSH PRIVATE KEY-----\n`);
  assert.equal(evalSyncSshKeygen(undefined, ["-y", "-f", "/key"], () => pem), undefined);
});


test("synchronous signing falls back without output for mismatched key material", () => {
  const raw = Buffer.from(fixture);
  raw[raw.lastIndexOf("ssh-ed25519") + 15]! ^= 1;
  const pem = Buffer.from(`-----BEGIN OPENSSH PRIVATE KEY-----\n${raw.toString("base64")}\n-----END OPENSSH PRIVATE KEY-----\n`);
  const message = Buffer.from("message");
  const validPem = Buffer.from(`-----BEGIN OPENSSH PRIVATE KEY-----\n${fixture.toString("base64")}\n-----END OPENSSH PRIVATE KEY-----\n`);
  assert.match(evalSyncSshKeygen(message, ["-Y", "sign", "-n", "file", "-f", "/key"], () => validPem)!, /^-----BEGIN SSH SIGNATURE-----/);
  for (const input of [[], ["/message"]]) {
    let writes = 0;
    const result = evalSyncSshKeygen(message, ["-Y", "sign", "-n", "file", "-f", "/key", ...input],
      path => path === "/key" ? pem : message,
      () => { writes++; return true; });
    assert.equal(result, undefined);
    assert.equal(writes, 0);
  }
});

test("synchronous SSH operations reject corrupt private-key padding without writes", () => {
  const raw = Buffer.from(fixture);
  raw[raw.length - 1] = 0;
  const pem = Buffer.from(`-----BEGIN OPENSSH PRIVATE KEY-----\n${raw.toString("base64")}\n-----END OPENSSH PRIVATE KEY-----\n`);
  const message = Buffer.from("message");
  for (const args of [["-y"], ["-l"], ["-Y", "sign", "/message"]]) {
    let writes = 0;
    assert.equal(evalSyncSshKeygen(undefined, [...args, "-f", "/key"],
      path => path === "/key" ? pem : message,
      () => { writes++; return true; }), undefined);
    assert.equal(writes, 0);
  }
});
