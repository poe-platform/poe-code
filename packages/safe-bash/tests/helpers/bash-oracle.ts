import { recordedNative } from "./recorded-native.js";
import assert from "node:assert/strict";


export const bashExecutable = "/bin/bash";
const version = recordedNative(import.meta.url, 0, bashExecutable, ["--noprofile", "--norc", "-c", 'printf "%s" "$BASH_VERSION"'], {
  encoding: "utf8", env: { LC_ALL: "C" }, timeout: 2000,
});
assert.ifError(version.error);
assert.equal(version.signal, null);
assert.equal(version.status, 0, version.stderr);
assert.equal(version.stderr, "");
const [major, minor] = version.stdout.split(".").map(Number);
assert.ok(Number.isInteger(major) && Number.isInteger(minor), `Invalid Bash version: ${version.stdout}`);
export const modernBashSkip = major! > 5 || major === 5 && minor! >= 2
  ? false : `GNU Bash 5.2+ oracle required; ${bashExecutable} is ${version.stdout}`;
