import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { basicCommands } from "../../../../src/commands/basic.js";
import { Shell } from "../../../../src/shell/shell.js";

function fixture(context: TestContext) {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), backgroundJobs: true });
  for (const command of basicCommands()) shell.register(command);
  let visited = 0;
  const iterate = Map.prototype[Symbol.iterator];
  Map.prototype[Symbol.iterator] = function* (this: Map<unknown, unknown>) {
    for (const entry of iterate.call(this)) {
      const [key, value] = entry;
      if (typeof key === "number" && value && typeof value === "object" && "jobId" in value && "completion" in value) visited++;
      yield entry;
    }
    return undefined;
  };
  context.after(async () => {
    Map.prototype[Symbol.iterator] = iterate;
    await shell.dispose();
  });
  return { shell, visits: () => visited };
}

for (const count of [16, 32]) for (const destination of [false, true]) {
  test(`ordinary wait reuses ${count} numeric PIDs across saved waits with destination=${destination}`, async context => {
    const { shell, visits } = fixture(context);
    const wait = `wait ${destination ? "-p chosen " : ""}$ids`;
    const result = await shell.exec(`ids=; for i in {1..${count}}; do : & ids+="$! "; done; last=$!;
      ${`${wait}; `.repeat(3)}
      ${destination ? '[[ $chosen == "$last" ]]' : ':'}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(visits(), 0, "numeric waits must not traverse the child table");
  });
}

for (const final of ["pid", "job", "invalid", "missing", "malformed"] as const) {
  test(`ordinary wait publishes only its final ${final} operand after mixed job and PID operands`, async context => {
    const { shell, visits } = fixture(context);
    const operand = { pid: '"0$second "', job: "%2", invalid: "bad", missing: "999999", malformed: "1x $second" }[final];
    const valid = final === "pid" || final === "job";
    const result = await shell.exec(`(exit 3) & first=$!; (exit 7) & second=$!;
      chosen=old; wait -p chosen %1 "$first" ${operand}; result=$?;
      printf '%s:%s\\n' "$result" "${valid ? '$chosen' : '${chosen-unset}'}";
      ${valid ? '[[ $chosen == "$second" ]]' : ':'}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, `${valid ? "7:1002" : final === "missing" ? "127:unset" : "1:unset"}\n`);
    const diagnostic = final === "invalid" ? "`bad': not a pid or valid job spec"
      : final === "missing" ? "pid 999999 is not a child of this shell"
      : final === "malformed" ? "`1x': not a pid or valid job spec" : undefined;
    assert.equal(result.stderr, diagnostic ? `shell: line 2: wait: ${diagnostic}\n` : "");
    assert.equal(visits(), final === "job" ? 2 : 0, "only the final job specification needs a PID lookup");
  });
}

test("ordinary wait without a destination does not reverse lookup job specifications", async context => {
  const { shell, visits } = fixture(context);
  const result = await shell.exec("(exit 3) & first=$!; (exit 7) & wait %1 $first %2");
  assert.equal(result.exitCode, 7);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(visits(), 0);
});
