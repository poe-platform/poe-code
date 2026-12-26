import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createRgCommand } from "./index.js";

// Recorded native output keeps CI independent of the host's ripgrep installation.
const reference = JSON.parse(readFileSync(new URL("./json-stats-reference.json", import.meta.url), "utf8"));

for (const fixture of reference.cases) {
  test(`JSON summary accounting matches native ripgrep: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const [path, content] of Object.entries<string>(fixture.files)) {
      await writeFuseFile(fs, `/${path}`, new TextEncoder().encode(content));
    }
    const values = createCommandArguments(fixture.args);
    let stdout = "", stderr = "";
    const result = await createRgCommand().execute({
      command: "rg", args: values.args, argumentValues: values, cwd: "/", env: {},
      fs, stdin: toByteSource(fixture.input), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, fixture.exitCode);
    assert.equal(stderr, fixture.stderr);
    if (fixture.text !== null) {
      assert.equal(stdout.replace(/^.* seconds (spent searching|total)\n/gm, ""), fixture.text);
      return;
    }
    const events = stdout.trim().split("\n").map(line => JSON.parse(line));
    for (const event of events) {
      delete event.data.elapsed_total;
      if (event.data.stats) delete event.data.stats.elapsed;
    }
    assert.deepEqual(events, fixture.events);
    const ends = events.filter(event => event.type === "end");
    const summary = events.at(-1);
    assert.equal(summary.type, "summary");
    for (const key of ["searches", "searches_with_match", "bytes_searched", "bytes_printed", "matched_lines", "matches"]) {
      assert.equal(summary.data.stats[key], ends.reduce((sum, event) => sum + event.data.stats[key], 0), key);
    }
  });
}
