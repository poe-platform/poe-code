import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncSshKeygen } from "../../src/commands/ssh/index.js";

// OpenSSH-generated fixture; only the private section's algorithm is changed.
test("synchronous SSH key parsing rejects a non-Ed25519 private section", () => {
  const raw = Buffer.from("b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZWQyNTUxOQAAACDAQnQ15i+Of1MklwnXBktlE+SVGw01achUlmXIqbadNQAAAJhj9MnVY/TJ1QAAAAtzc2gtZWQyNTUxOQAAACDAQnQ15i+Of1MklwnXBktlE+SVGw01achUlmXIqbadNQAAAEDE8qUZbd+l3PSotPkE2F+Q8poqkVf7xkyxlHW9sJjj8cBCdDXmL45/UySXCdcGS2UT5JUbDTVpyFSWZciptp01AAAAEmFsaWNlQGV4YW1wbGUudGVzdAECAw==", "base64");
  raw.write("ssh-invalid", raw.lastIndexOf("ssh-ed25519"));
  const pem = Buffer.from(`-----BEGIN OPENSSH PRIVATE KEY-----\n${raw.toString("base64")}\n-----END OPENSSH PRIVATE KEY-----\n`);
  assert.equal(evalSyncSshKeygen(undefined, ["-y", "-f", "/key"], () => pem), undefined);
});
