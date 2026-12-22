import { homedir } from "node:os";
import { runHarnessCodegen } from "../packages/agent-harness/src/index.js";
import { createNodeHost } from "@poe-code/agent-harness-tools/node-host";

const fs = createNodeHost(homedir());
try {
  await runHarnessCodegen({ fs });
} finally {
  await fs.destroy();
}
