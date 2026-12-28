import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, writeFuseFile} from "@poe-code/safe-fs/core";
import {Shell} from "../src/shell/index.js";
import {pandocCommands} from "../src/commands/pandoc/index.js";

test("bundled Pandoc consumes YAML comments, blank lines, quoted keys and unindented sequences", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs, cwd: "/"}).use(pandocCommands());
  try {
    await writeFuseFile(fs, "/input.md", new TextEncoder().encode(
      '---\n# metadata\n"title": Report\n\nétiquette: Bonjour\nauthor:\n- Ada\n- Grace\nabstract: |\n  First\n\n  Second\n---\n\nBody\n'
    ));
    const result = await shell.exec("pandoc -f markdown -t json input.md");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const document = JSON.parse(result.stdout);
    const inlines = (c: string) => ({t: "MetaInlines", c: [{t: "Str", c}]});
    assert.deepEqual(document.meta.title, inlines("Report"));
    assert.deepEqual(document.meta.étiquette, inlines("Bonjour"));
    assert.deepEqual(document.meta.author, {t: "MetaList", c: [inlines("Ada"), inlines("Grace")]});
    assert.ok(document.meta.abstract);
    assert.deepEqual(document.blocks, [{t: "Para", c: [{t: "Str", c: "Body"}]}]);
  } finally {await shell.dispose(); await fs.destroy();}
});

test("bundled Pandoc preserves YAML null positions and map keys", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs, cwd: "/"}).use(pandocCommands());
  try {
    await writeFuseFile(fs, "/input.md", new TextEncoder().encode(
      '---\nx: [Ada, null, Grace, "", true, false]\nempty: null\nnested: {empty: null}\n---\n\nBody\n'
    ));
    const result = await shell.exec("pandoc -f markdown -t json input.md");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const inlines = (c: string) => ({t: "MetaInlines", c: [{t: "Str", c}]});
    assert.deepEqual(JSON.parse(result.stdout).meta, {
      x: {t: "MetaList", c: [inlines("Ada"), {t: "MetaString", c: ""}, inlines("Grace"),
        {t: "MetaInlines", c: []}, {t: "MetaBool", c: true}, {t: "MetaBool", c: false}]},
      empty: {t: "MetaString", c: ""},
      nested: {t: "MetaMap", c: {empty: {t: "MetaString", c: ""}}}
    });
  } finally {await shell.dispose(); await fs.destroy();}
});
