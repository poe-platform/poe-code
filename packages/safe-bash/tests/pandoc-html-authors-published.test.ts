import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {Shell} from "../src/shell/index.js";
import {pandocCommands} from "../src/commands/pandoc/index.js";
import {jqCommands} from "../src/commands/jq/index.js";
import {printfCommands} from "../src/commands/printf/index.js";

test("bundled Pandoc preserves both HTML authors through a shell pipeline", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs, cwd: "/", env: {LC_ALL: "C", TZ: "UTC"}}).use(printfCommands()).use(pandocCommands()).use(jqCommands());
  try {
    const result = await shell.exec(`printf %s '<html><head><meta name="author" content="Ada"><meta name="author" content="Grace"></head><body><p>Body</p></body></html>' | pandoc -f html -t json | jq -c .meta.author`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, '{"t":"MetaList","c":[{"t":"MetaInlines","c":[{"t":"Str","c":"Ada"}]},{"t":"MetaInlines","c":[{"t":"Str","c":"Grace"}]}]}\n');
  } finally {await shell.dispose(); await fs.destroy();}
});
