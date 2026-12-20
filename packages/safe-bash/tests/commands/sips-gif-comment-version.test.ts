import assert from "node:assert/strict";
import { it } from "node:test";
import { runSipsCli } from "../../src/commands/sips/index.js";

it("writes GIF89a comments through the published sips SDK", async () => {
  const files = new Map([["/sample.gif", Buffer.from("474946383761010001008000004c6971ff00002c00000000010001000002024c01003b", "hex")]]);
  const result = await runSipsCli(["-s", "description", "Photo", "/sample.gif"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(Buffer.from(files.get("/sample.gif")!).toString("hex"),
    "474946383961010001008000004c6971ff000021fe0550686f746f002c00000000010001000002024c01003b");
});
