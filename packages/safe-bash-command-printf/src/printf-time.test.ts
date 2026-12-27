import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, shellValueFromBytes, toByteSource } from "safe-bash-contracts";
import { TimeZone } from "safe-bash-calendar-engine/time-env/calendar";
import { formatDate } from "safe-bash-calendar-engine/time-env/format";
import { settings } from "safe-bash-calendar-engine/time-env/shared";
import { createPrintfCommand } from "./index.js";
import { printfTime } from "./printf-time.js";

// Recorded Bash/glibc results at the Unix epoch in C.UTF-8 and UTC.
for (const [format, expected] of [
  ["%-5Y", " 1970"],
  ["%-5d", "    1"],
  ["%-10B", "   January"],
  ["%_5Y", " 1970"],
  ["%05Y", "01970"],
  ["%5Y", "01970"],
  ["%-Y|%-d|%-B", "1970|1|January"],
  ["%-1Y|%-1d|%-1B", "1970|1|January"],
  ["%0-5Y|%-05Y|%_-5d|%-_5d|%-^10B|%-5EY|%-5Od", " 1970|01970|    1|    1|   JANUARY| 1970|    1"],
  ["%N|%Q|%K", "%N|%Q|%K"],
  ["%:z|%::z", "%:z|%::z"],
  ["%E|%O", "%E|%O"],
  ["%_Q|%-N|%^K|%#Q|%0Q", "%_Q|%-N|%^K|%#Q|%0Q"],
  ["%_3EQ|%0ON", "%_3EQ|%0ON"],
  ["%-5Q|%-5N|%-5E", "%-5Q|%-5N|%-5E"],
  ["%E", "%E"],
  ["%_", "%_"],
  ["%_E", "%_E"],
  ["%Q%Y|%E|%m|%O", "%Q1970|%E|01|%O"],
  ["%Y-%m-%d", "1970-01-01"],
  ["%%|%n|%t|%", "%|\n|\t|%"],
  ["%E%Y|%O%Y", "%Y|%Y"],
] as const) {
  for (const carrier of ["string", "bytes"] as const) {
    test(`timestamp preserves conversions in ${JSON.stringify(format)} with ${carrier} arguments`, async () => {
      const values = [`%(${format})T`, "0"];
      const argumentValues = createCommandArguments(carrier === "string" ? values
        : values.map(value => shellValueFromBytes(new TextEncoder().encode(value))));
      const fs = createMemoryFuseFileSystem();
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      try {
        const result = await createPrintfCommand().execute({
          command: "printf", args: argumentValues.args, argumentValues, cwd: "/",
          env: { LC_ALL: "C.UTF-8", TZ: "UTC0" }, fs,
          stdin: toByteSource(new Uint8Array()), signal: new AbortController().signal,
          stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
          stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        });
        assert.deepEqual({ ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() },
          { exitCode: 0, stdout: expected, stderr: "" });
      } finally {
        await fs.destroy();
      }
    });
  }
}

test("timestamp minus widths preserve GNU date semantics and allocation limits", async () => {
  assert.equal(formatDate("%-5Y|%-5d|%-10B", 0n, new TimeZone("UTC0"), settings({}).limits, "C.UTF-8"),
    "1970|1|January\n");
  await assert.rejects(printfTime("%-1000001Y", 0n, { TZ: "UTC0" }, new AbortController().signal),
    /format width/);
});
