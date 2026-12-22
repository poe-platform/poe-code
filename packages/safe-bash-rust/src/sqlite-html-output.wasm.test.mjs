import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

test(`Rust sqlite3 escapes HTML headers and values`, async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    const result = await shell.exec(`sqlite3 :memory: <<'SQL'
.headers on
.mode html
SELECT char(97,39,122,38,60,62,34) AS "h'&<>", x'61277a263c3e22' AS blob, char(97,39,122,0,38) AS nul;
.headers off
.nullvalue "n'&<>"
SELECT NULL;
SQL`);
    assert.deepEqual([result.exitCode, result.stderr], [0, ""]);
    assert.equal(result.stdout, '<TR><TH>h&#39;&amp;&lt;&gt;</TH>\n<TH>blob</TH>\n<TH>nul</TH>\n</TR>\n' +
      '<TR><TD>a&#39;z&amp;&lt;&gt;&quot;</TD>\n<TD>a&#39;z&amp;&lt;&gt;&quot;</TD>\n<TD>a&#39;z</TD>\n</TR>\n' +
      '<TR><TD>n&#39;&amp;&lt;&gt;</TD>\n</TR>\n');
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
