import assert from "node:assert/strict";
import { test } from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { writeText } from "../../src/contracts/index.js";
import { setup } from "./helpers.js";

for (const [description, declaration, options, removed] of [
  ["absent target", "declare -n job=result", "", true],
  ["assigned target", "result=ready; declare -n job=result", "", false],
  ["empty target", "result=; declare -n job=result", "", false],
  ["declared target", "declare result; declare -n job=result", "", false],
  ["exported target", "export result; declare -n job=result", "", false],
  ["array target", "declare -a result; declare -n job=result", "", false],
  ["chained absent target", "declare -n result=missing job=result", "", true],
  ["explicit variable selection", "declare -n job=result", "-v", false],
  ["explicit reference selection", "declare -n job=result", "-n", false],
  ["explicit function selection", "declare -n job=result", "-f", true],
] as const) {
  test(`unset nameref function fallback: ${description}`, async context => {
    const { shell, commands } = setup();
    for (const command of basicCommands()) commands.register(command);
    commands.register({ name: "job", async execute({ stdout }) {
      await writeText(stdout, "command\n");
      return { exitCode: 0 };
    } });
    context.after(() => shell.dispose());
    const result = await shell.exec(`job() { echo function; }; ${declaration}; unset ${options} job; unset_status=$?; declare -F job >/dev/null; echo "unset=$unset_status declared=$?"; job`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, removed ? "unset=0 declared=1\ncommand\n" : "unset=0 declared=0\nfunction\n");
  });
}
