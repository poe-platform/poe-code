import assert from "node:assert/strict";
import test from "node:test";
import { defaultNetworkLimits } from "safe-bash-network-engine/types";
import { parseArguments } from "./args.js";

test("curl accepts trace, progress, and remote header options", () => {
  const args = parseArguments(["-OJ#", "--trace-ascii", "/trace", "--trace-time", "https://example.test/"], defaultNetworkLimits);
  assert.equal(args.remoteHeaderName, true);
  assert.equal(args.remoteName, true);
  assert.equal(args.progressBar, true);
  assert.equal(args.trace, "/trace");
  assert.equal(args.traceAscii, true);
  assert.equal(args.traceTime, true);
});

test("trace and progress are global, remote header naming resets at next", () => {
  const args = parseArguments(["--trace", "-", "--progress-meter", "-J", "https://example.test/1", "--next", "https://example.test/2"], defaultNetworkLimits);
  assert.equal(args.operations?.[0]?.trace, "-");
  assert.equal(args.operations?.[0]?.progressMeter, true);
  assert.equal(args.operations?.[0]?.remoteHeaderName, undefined);
});

test("later verbosity and progress controls override earlier controls", () => {
  const args = parseArguments(["--trace", "/trace", "-v", "--trace-ascii", "%", "-#", "--no-progress-meter", "--no-trace-time", "https://example.test/"], defaultNetworkLimits);
  assert.equal(args.trace, "%");
  assert.equal(args.traceAscii, true);
  assert.equal(args.verbose, false);
  assert.equal(args.progressMeter, false);
  assert.equal(args.traceTime, false);
});
