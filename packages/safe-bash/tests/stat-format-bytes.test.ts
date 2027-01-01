import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../src/shell/index.js";
import { statCommands } from "../src/commands/stat/index.js";
import { fixture } from "./commands/helpers.js";

test("the bundled stat command preserves shell format bytes", async t => {
  const fs = await fixture({ file: "abc" });
  const shell = new Shell({ fs, cwd: "/work", env: { LC_ALL: "C", TZ: "UTC" } }).use(statCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  for (const [source, expected] of [
    [String.raw`stat -c $'A\xff%s\xfeZ' file`, "41ff33fe5a0a"],
    [String.raw`stat --format=$'A\xfe%n\xffZ' file`, "41fe66696c65ff5a0a"],
    [String.raw`stat --printf=$'A\xff%s\xfeZ' file`, "41ff33fe5a"],
    [String.raw`stat --printf='A\377%sZ' file`, "41ff335a"],
    ["stat -c 'Aé%sZ' file", "41c3a9335a0a"],
    ["stat --printf='L%*%.*%..R|%s' file", "4c3f3f3f527c33"],
    ["stat -c 'L%1*%.2*%08.3*R|%s' file", "4c3f3f3f527c330a"],
    ["stat --file-system --printf='L%*%.*%..R' file", "4c3f3f3f52"],
    ["stat --file-system -c 'L%1*%.2*%08.3*R' file", "4c3f3f3f520a"],
  ]) {
    const result = await shell.exec(source!);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(Buffer.from(result.stdoutBytes).toString("hex"), expected, source);
  }
});
