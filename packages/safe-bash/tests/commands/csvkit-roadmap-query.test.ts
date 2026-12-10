import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { csvkitCommands } from "../../src/commands/csvkit/index.js";
import { Shell } from "../../src/shell/index.js";

test("default csvsql joins VFS CSV tables and groups numeric sums through Shell", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/customers.csv", new TextEncoder().encode("id,name\n1,Alice\n2,Bob\n3,Alice\n4,No orders\n"));
  await writeFuseFile(fs, "/orders.csv", new TextEncoder().encode("customer_id,amount\n1,10.5\n2,3\n1,7.25\n3,2.5\n2,4.5\n99,1000\n"));
  const shell = new Shell({ fs: fs, cwd: "/" }).use(csvkitCommands());
  try {
    const result = await shell.exec(`csvsql --query 'SELECT customers.name, SUM(orders.amount) AS total, COUNT(*) AS orders_count FROM orders JOIN customers ON orders.customer_id = customers.id GROUP BY customers.name ORDER BY total DESC' orders.csv customers.csv`);
    assert.deepEqual({ exitCode: result.exitCode, stderr: result.stderr, stdout: result.stdout }, {
      exitCode: 0,
      stderr: "",
      stdout: "name,total,orders_count\nAlice,20.25,3\nBob,7.5,2\n",
    });
  } finally { await shell.dispose(); }
});
