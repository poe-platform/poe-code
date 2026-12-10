import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

const cases = [
  {
    "setup": ".mode csv\n.separator | !\n",
    "sql": "SELECT 'a|b','x,y';",
    "stdout": "\"a|b\"|x,y!",
    "stderr": "",
    "status": 0
  },
  {
    "setup": ".mode csv\n.separator \"::\" \"END\"\n.headers on\n",
    "sql": "SELECT 'a::b' AS \"a::b\",'x,y' AS \"x,y\",'a:b' AS \"a:b\";",
    "stdout": "\"a::b\"::x,y::a:bEND\"a::b\"::x,y::a:bEND",
    "stderr": "",
    "status": 0
  },
  {
    "setup": ".mode csv\n.separator \"|\" \"!\"\n",
    "sql": "SELECT 'a b','',NULL,'a!b';",
    "stdout": "\"a b\"|\"\"||a!b!",
    "stderr": "",
    "status": 0
  },
  {
    "setup": ".mode csv\n.separator \"|\"\n",
    "sql": "SELECT 'a'||char(10)||'b','x';",
    "stdout": "\"a\nb\"|x\r\n",
    "stderr": "",
    "status": 0
  },
  {
    "setup": ".mode csv\n.separator \"\" \"\"\n",
    "sql": "SELECT 'ab','x,y';",
    "stdout": "\"ab\"\"x,y\"",
    "stderr": "",
    "status": 0
  },
  {
    "setup": ".mode csv\n.separator \"|\" \"!\"\n",
    "sql": "CREATE TABLE t(a,b); INSERT INTO t VALUES('a|b','x,y') RETURNING *;",
    "stdout": "\"a|b\"|x,y!",
    "stderr": "",
    "status": 0
  },
  {
    "setup": ".mode csv\n.separator \"|\" \"!\"\n",
    "sql": "CREATE TABLE t(a,b); INSERT INTO t VALUES('a|b','x,y'); UPDATE t SET b='' RETURNING *;",
    "stdout": "\"a|b\"|\"\"!",
    "stderr": "",
    "status": 0
  },
  {
    "setup": ".mode csv\n.separator \"|\" \"!\"\n",
    "sql": "CREATE TABLE t(a,b); INSERT INTO t VALUES('a|b',NULL); DELETE FROM t RETURNING *;",
    "stdout": "\"a|b\"|!",
    "stderr": "",
    "status": 0
  },
  {
    "setup": ".mode csv\n.separator \"|\" \"!\"\n.headers on\n",
    "sql": "CREATE TABLE t(a,b); INSERT INTO t VALUES('a|b','x,y') RETURNING *;",
    "stdout": "a|b!\"a|b\"|x,y!",
    "stderr": "",
    "status": 0
  },
  {
    "setup": ".mode csv\n.separator \"|\" \"!\"\n.headers on\n",
    "sql": "CREATE TABLE t(a,b); INSERT INTO t VALUES('a|b','x,y'); UPDATE t SET b='' RETURNING *;",
    "stdout": "a|b!\"a|b\"|\"\"!",
    "stderr": "",
    "status": 0
  },
  {
    "setup": ".mode csv\n.separator \"|\" \"!\"\n.headers on\n",
    "sql": "CREATE TABLE t(a,b); INSERT INTO t VALUES('a|b',NULL); DELETE FROM t RETURNING *;",
    "stdout": "a|b!\"a|b\"|!",
    "stderr": "",
    "status": 0
  }
];
for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite CSV uses configured separators and native quoting`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd:"/",forceNative:true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs:createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const {setup,sql,stdout} of cases) {
      const result = await shell.exec("sqlite3 :memory:",{stdin:setup+sql+"\n"});
      assert.equal(result.exitCode,0,result.stderr);
      assert.equal(result.stderr,"");
      assert.equal(result.stdout,stdout,setup+sql);
    }
    if (runtime === "Rust") assert.equal(shell._companion,null);
  } finally {await shell.dispose();}
});
