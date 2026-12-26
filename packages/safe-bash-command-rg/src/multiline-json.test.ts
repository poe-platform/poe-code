import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createRgCommand } from "./index.js";

// Recorded native output keeps CI independent of the host's ripgrep installation.
const reference = JSON.parse(readFileSync(new URL("./multiline-json-reference.json", import.meta.url), "utf8"));

for (const fixture of reference.cases) {
  test(`multiline JSON matches native ripgrep: ${fixture.name}`, async t => {
    const values = createCommandArguments([...fixture.args, "-"]);
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stdout = "", stderr = "";
    const result = await createRgCommand().execute({
      command: "rg", args: values.args, argumentValues: values, cwd: "/", env: {},
      fs, stdin: toByteSource(fixture.input),
      signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(stderr, "");
    if (fixture.text !== null) {
      assert.equal(stdout, fixture.text);
      return;
    }
    const events = stdout.trim().split("\n").map(line => JSON.parse(line));
    assert.deepEqual(events.filter(event => event.type === "match" || event.type === "context"), fixture.events);
    assert.equal(events[0].type, "begin");
    assert.equal(events.at(-2).type, "end");
    assert.equal(events.at(-1).type, "summary");
    for (const event of events.slice(-2)) {
      const { elapsed, ...stats } = event.data.stats;
      assert.ok(elapsed.secs >= 0 && elapsed.nanos >= 0);
      assert.deepEqual(stats, fixture.stats);
    }
    const printed = stdout.split("\n").filter(line => /"type":"(?:begin|match|context)"/.test(line)).join("\n") + "\n";
    assert.equal(events.at(-1).data.stats.bytes_printed, Buffer.byteLength(printed));
  });
}
