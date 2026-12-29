import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, shellValueFromBytes, toByteSource } from "safe-bash-contracts";
import { TimeZone } from "safe-bash-calendar-engine/time-env/calendar";
import { formatDate } from "safe-bash-calendar-engine/time-env/format";
import { settings } from "safe-bash-calendar-engine/time-env/shared";
import { createPrintfCommand } from "./index.js";
import { printfTime } from "./printf-time.js";

// Recorded Bash/glibc results in UTC, defaulting to the Unix epoch and C.UTF-8.
for (const [format, expected, seconds = "0", locale = "C.UTF-8"] of [
  ["%OB|%Ob|%Oh|%B|%b|%h|%Od", "January|Jan|Jan|January|Jan|Jan|01", "0", "C"],
  ["%OB|%Ob|%Oh|%B|%b|%h|%Od", "January|Jan|Jan|January|Jan|Jan|01"],
  ["%OB|%Ob|%Oh|%B|%b|%h|%Od", "styczeń|sty|sty|stycznia|sty|sty|01", "0", "pl_PL.UTF-8"],
  ["%OB|%Ob|%Oh|%B|%b|%h|%Od", "Май|май|май|мая|мая|мая|01", "10368000", "ru_RU.UTF-8"],
  ["%OB|%Ob|%Oh|%B|%b|%h|%Od", "gener|gen.|gen.|de gener|de gen.|de gen.|01", "0", "ca_ES.UTF-8"],
  ["%OB|%Ob|%Oh|%B|%b|%h|%Od", "janvier|janv.|janv.|janvier|janv.|janv.|01", "0", "fr_FR.UTF-8"],
  ["%OB|%Ob|%Oh|%B|%b|%h|%Od", "1月| 1月| 1月|1月| 1月| 1月|一", "0", "ja_JP.UTF-8"],
  ["%Y|%y|%C|%G|%g|%F", "0|00|0|-1|99|0-01-01", "-62167219200"],
  ["%Y|%y|%C|%G|%g|%F", "1|01|0|1|01|1-01-01", "-62135596800"],
  ["%Y|%y|%C|%G|%g|%F", "999|99|9|999|99|999-01-01", "-30641760000"],
  ["%Y|%y|%C|%G|%g|%F", "10000|00|100|9999|99|10000-01-01", "253402300800"],
  ["%Y|%y|%C|%G|%g|%F", "1970|70|19|1970|70|1970-01-01"],
  ["%Y|%y|%C|%G|%g|%F", "-1|99|-1|-2|98|-1-01-01", "-62198755200"],
  ["%0Y|%_Y|%5Y|%5C|%5G|%5g|%EY|%EC|%Ey", "0|0|00000|00000|-0001|00099|0|0|00", "-62167219200"],
  ["%c|%D|%x", "Fri Jan  1 00:00:00 -1|01/01/99|01/01/99", "-62198755200"],
  ["%F|%15F|%015F|%_15F|%-15F", "1-01-01|        1-01-01|000000001-01-01|        1-01-01|        1-01-01", "-62135596800"],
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
    test(`timestamp preserves conversions in ${JSON.stringify(format)} at ${seconds} in ${locale} with ${carrier} arguments`, async () => {
      const values = [`%(${format})T`, seconds];
      const argumentValues = createCommandArguments(carrier === "string" ? values
        : values.map(value => shellValueFromBytes(new TextEncoder().encode(value))));
      const fs = createMemoryFuseFileSystem();
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      try {
        const result = await createPrintfCommand().execute({
          command: "printf", args: argumentValues.args, argumentValues, cwd: "/",
          env: { LC_ALL: locale, TZ: "UTC0" }, fs,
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

test("timestamp minus widths preserve GNU date semantics and caller limits", async () => {
  assert.equal(formatDate("%-5Y|%-5d|%-10B", 0n, new TimeZone("UTC0"), settings({}).limits, "C.UTF-8"),
    "1970|1|January\n");
  await assert.rejects(printfTime("%-1000001Y", 0n, { TZ: "UTC0" }, new AbortController().signal, 1_000_000),
    /format width/);
});
