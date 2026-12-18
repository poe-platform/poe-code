import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

async function run(args: string[], overrides: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", new Uint8Array());
  await writeFuseFile(fs, "/b", new Uint8Array());
  let stdout = "", stderr = "", held = 0, reservations = 0, releases = 0;
  try {
    const result = await createFindCommand().execute({
      command: "find", args, cwd: "/", env: {}, fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      memoryBudget: { reserve(bytes) {
        held += bytes;
        reservations++;
        return () => { held -= bytes; releases++; };
      } },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { assert.ok(bytes.length <= 4096); stderr += new TextDecoder().decode(bytes); } },
      ...overrides,
    });
    return { ...result, stdout, stderr };
  } finally {
    assert.ok(reservations > 0);
    assert.equal(held, 0);
    assert.equal(releases, reservations);
  }
}

for (const predicate of ["-true", "-false"]) {
  test(`find -D rates reports ${predicate} without changing selected output`, async () => {
    const success = predicate === "-true";
    assert.deepEqual(await run(["-D", "rates", "/a", predicate]), {
      exitCode: 0, stdout: success ? "/a\n" : "",
      stderr: `find: predicate success rates\n["${predicate}"]: successes=${success ? 1 : 0} failures=${success ? 0 : 1}\n`,
    });
    assert.equal((await run(["/a", predicate])).stderr, "");
  });
}

test("rates count each occurrence only when short-circuit evaluation reaches it", async () => {
  assert.deepEqual(await run(["-D", "rates", "/a", "/b", "(", "-name", "a", "-o", "-false", ")", "-a", "-print"]), {
    exitCode: 0, stdout: "/a\n",
    stderr: 'find: predicate success rates\n["-name","a"]: successes=1 failures=1\n["-false"]: successes=0 failures=1\n["-print"]: successes=1 failures=0\n',
  });
  assert.deepEqual(await run(["-D", "rates", "/a", "-true", "-o", "-true", ",", "!", "-false"]), {
    exitCode: 0, stdout: "/a\n",
    stderr: 'find: predicate success rates\n["-true"]: successes=1 failures=0\n["-true"]: successes=0 failures=0\n["-false"]: successes=0 failures=1\n',
  });
});

test("rates await asynchronous predicates and stop counting after quit", async () => {
  assert.deepEqual(await run(["-D", "rates", "/a", "/b", "-exec", "probe", "{}", ";", "-o", "-quit", ",", "-true"], {
    async invoke() { return { exitCode: 1 }; },
  }), {
    exitCode: 0, stdout: "",
    stderr: 'find: predicate success rates\n["-exec","probe","{}",";"]: successes=0 failures=1\n["-quit"]: successes=1 failures=0\n["-true"]: successes=0 failures=0\n',
  });
});

for (const debug of [["-D", "tree,rates"], ["-D", "tree", "-D", "rates"]]) {
  test(`rates compose with tree diagnostics: ${debug.join(" ")}`, async () => {
    const result = await run([...debug, "/a", "-true"]);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "/a\n");
    assert.equal(result.stderr, 'find: virtual expression tree (evaluation order; no optimizer)\nAND(["-true"], implicit -print)\nfind: predicate success rates\n["-true"]: successes=1 failures=0\n');
  });
}

test("rates stream escaped long arguments and respect stderr backpressure", async () => {
  const argument = "x".repeat(1023) + '😀\n\t"\\' + "é".repeat(5000);
  const decoder = new TextDecoder();
  let stderr = "", writing = false, writes = 0;
  const result = await run(["-D", "rates", "/a", "-exec", "probe", argument, ";"], {
    async invoke() { return { exitCode: 0 }; },
    stderr: { async write(bytes) {
      assert.equal(writing, false);
      writing = true;
      writes++;
      assert.ok(bytes.length <= 4096);
      await Promise.resolve();
      stderr += decoder.decode(bytes, { stream: true });
      writing = false;
    } },
  });
  assert.equal(result.exitCode, 0);
  assert.ok(writes > 1);
  assert.equal(stderr + decoder.decode(), `find: predicate success rates\n${JSON.stringify(["-exec", "probe", argument, ";"])}: successes=1 failures=0\n`);
});

test("stderr failure releases all rates and diagnostic ownership after selected output", async () => {
  let printed = false, writes = 0;
  const result = await run(["-D", "rates", "/a", "-true"], {
    stdout: { async write(bytes) { assert.equal(new TextDecoder().decode(bytes), "/a\n"); printed = true; } },
    stderr: { async write() { writes++; assert.equal(printed, true); throw new FsError("EPIPE"); } },
  });
  assert.notEqual(result.exitCode, 0);
  assert.equal(writes, 1);
});

for (const phase of ["evaluation", "summary"] as const) {
  test(`cancellation during ${phase} releases rates ownership without further writes`, async () => {
    const controller = new AbortController();
    const reason = new Error(`cancel ${phase}`);
    let writes = 0;
    await assert.rejects(run(["-D", "rates", "/a", "-print"], {
      signal: controller.signal,
      stdout: { async write() { if (phase === "evaluation") controller.abort(reason); } },
      stderr: { async write() { writes++; controller.abort(reason); } },
    }), error => error === reason);
    assert.equal(writes, phase === "evaluation" ? 0 : 1);
  });
}
