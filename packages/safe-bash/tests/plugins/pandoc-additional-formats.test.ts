import assert from "node:assert/strict";
import test from "node:test";
import {readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {Shell} from "../../src/shell/index.js";
import {pandocCommands} from "../../src/commands/pandoc/index.js";

test("published pandoc converts additional formats in pipelines and preserves failed file output", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs}).use(pandocCommands());
  try {
    const result = await shell.exec("pandoc -f native -t org | pandoc -f org -t html", {stdin: '[Para [Str "Hello",Space,Strong [Str "world"]]]'});
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "<p>Hello <strong>world</strong></p>\n");
    await writeFuseFile(fs, "/notes.typ", new TextEncoder().encode("Hello #strong[world]\n"));
    const written = await shell.exec("pandoc /notes.typ -o /notes.jats");
    assert.equal(written.exitCode, 0, written.stderr);
    const published = new TextDecoder().decode(await readFuseFile(fs, "/notes.jats"));
    assert.equal(published, "<p>Hello <bold>world</bold></p>\n");
    await writeFuseFile(fs, "/notes.typ", new TextEncoder().encode('#read("/secret")'));
    const failed = await shell.exec("pandoc /notes.typ -o /notes.jats");
    assert.notEqual(failed.exitCode, 0);
    assert.match(failed.stderr, /E_UNSUPPORTED_FEATURE/);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/notes.jats")), published);
  } finally {await shell.dispose();}
});
