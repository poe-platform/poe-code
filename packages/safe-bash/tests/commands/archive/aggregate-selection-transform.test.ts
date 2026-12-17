import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, readlinkFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { archive, fixture, member } from "./helpers.js";

test("published tar selects POSIX patterns and scopes transformed member and link names", async () => {
  const { fs, shell } = await fixture();
  try {
    const bytes = archive(
      member("src/Report7.txt", Buffer.from("contents")),
      member("src/link", undefined, "2", "Report7.txt"),
      member("src/hard", undefined, "1", "src/Report7.txt"),
    );
    const selected = await shell.exec(String.raw`tar -tf - --wildcards --no-anchored --ignore-case --no-wildcards-match-slash 'report[[:digit:]].txt' --transform='s,[A-Z],\l&,g' --show-transformed-names`, { stdin: bytes });
    assert.equal(selected.exitCode, 0, selected.stderr);
    assert.equal(selected.stdout, "src/report7.txt\n");
    assert.equal(selected.stderr, "");
    const restored = await shell.exec("tar -xf - -C /out --transform='s,^src/,bundle/,S'", { stdin: bytes });
    assert.equal(restored.exitCode, 0, restored.stderr);
    assert.equal(restored.stdout, "");
    assert.equal(restored.stderr, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/out/bundle/hard")).toString(), "contents");
    assert.equal(await readlinkFusePath(fs, "/out/bundle/link"), "Report7.txt");
    assert.equal((await statFusePath(fs, "/out/bundle/hard")).ino, (await statFusePath(fs, "/out/bundle/Report7.txt")).ino);
  } finally { await shell.dispose(); }
});
