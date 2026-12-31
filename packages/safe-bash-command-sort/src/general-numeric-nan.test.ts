import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createSortCommand } from "./index.js";

// Recorded GNU coreutils 9.4, Linux x86-64, LC_ALL=C. NaN payloads and case
// are equivalent within each sign; negative NaNs precede positive NaNs.
const cases = [
  [["-gs"], {"-":"nan\n-nan\n"}, "-nan\nnan\n", "", 0],
  [["-gu"], {"-":"nan\n-nan\n"}, "-nan\nnan\n", "", 0],
  [["-gu"], {"-":"-nan\nnan\n"}, "-nan\nnan\n", "", 0],
  [["-grs"], {"-":"-nan\nnan\n"}, "nan\n-nan\n", "", 0],
  [["-gru"], {"-":"-NaN(foo)\nnan(bar)\n-nan(1)\n+NAN\n"}, "nan(bar)\n-NaN(foo)\n", "", 0],
  [["-gs"], {"-":"NaN(foo)\n-nan(bar)\n+NAN\n-NaN(1)\nnan\n"}, "-nan(bar)\n-NaN(1)\nNaN(foo)\n+NAN\nnan\n", "", 0],
  [["-gu"], {"-":"+NAN(foo)\nnan(1)\nNaN\n-nan(bar)\n-NaN(2)\n"}, "-nan(bar)\n+NAN(foo)\n", "", 0],
  [["-gs"], {"-":"inf\n0\n-nan\n-2\nnan\ninvalid\n-inf\n-0\n2\n"}, "invalid\n-nan\nnan\n-inf\n-2\n0\n-0\n2\ninf\n", "", 0],
  [["-gu"], {"-":"-0\n0\n+0\nNaN\n-nan\n-inf\ninvalid\ninf\n"}, "invalid\n-nan\nNaN\n-inf\n-0\ninf\n", "", 0],
  [["-s","-t:","-k2,2g"], {"-":"a:nan\nz:-nan\nb:+NAN\ny:-NaN(foo)\n"}, "z:-nan\ny:-NaN(foo)\na:nan\nb:+NAN\n", "", 0],
  [["-u","-t:","-k2,2gr"], {"-":"a:-nan\nz:nan\nb:-NAN(foo)\ny:+NaN(1)\n"}, "z:nan\na:-nan\n", "", 0],
  [["-s","-t:","-k2,2g","-k3,3nr"], {"-":"a:nan:1\nb:-nan:1\nc:nan:2\nd:-NAN(foo):2\n"}, "d:-NAN(foo):2\nb:-nan:1\nc:nan:2\na:nan:1\n", "", 0],
  [["-guz"], {"-":"nan\u0000-nan\u0000+NAN(foo)\u0000-NaN(1)\u0000"}, "-nan\u0000nan\u0000", "", 0],
  [["-gms","left","right"], {"left":"nan\n","right":"-nan\n"}, "-nan\nnan\n", "", 0],
  [["-gmu","left","right"], {"left":"-nan(foo)\nnan(foo)\n","right":"-NAN(bar)\n+NaN(bar)\n"}, "-nan(foo)\nnan(foo)\n", "", 0],
  [["-gmru","left","right"], {"left":"nan(foo)\n-nan(foo)\n","right":"+NaN(bar)\n-NAN(bar)\n"}, "nan(foo)\n-nan(foo)\n", "", 0],
  [["-gmu","-t:","-k2,2","-ooutput","left","right"], {"left":"a:nan\n","right":"z:-nan\n"}, "z:-nan\na:nan\n", "", 0],
  [["-gcu"], {"-":"-nan\nnan\n"}, "", "", 0],
  [["-gcs"], {"-":"nan\n-nan\n"}, "", "sort: -:2: disorder: -nan\n", 1],
  [["-gcu"], {"-":"-nan(foo)\n-NAN(bar)\n"}, "", "sort: -:2: disorder: -NAN(bar)\n", 1],
  [["-gCu"], {"-":"-nan\nnan\n"}, "", "", 0],
  [["-gCrs"], {"-":"-nan\nnan\n"}, "", "", 1],
  [["-cu","-t:","-k2,2g"], {"-":"z:-nan\na:nan\n"}, "", "", 0],
] as const;

for (const [args, inputs, expected, diagnostics, exitCode] of cases) for (const width of [1, 1024]) {
  test(`general numeric NaN signs ${args.join(" ")} ${JSON.stringify(inputs)}, chunk ${width}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const output: Uint8Array[] = [], errors: Uint8Array[] = [];
    const stdin = Buffer.from("-" in inputs ? inputs["-"] : "");
    try {
      for (const [name, value] of Object.entries(inputs)) {
        if (name !== "-") await writeFuseFile(fs, `/${name}`, Buffer.from(value));
      }
      const result = await createSortCommand().execute({
        command: "sort", args, fs, cwd: "/", env: { LC_ALL: "C" }, signal: new AbortController().signal,
        stdin: (async function* () {
          const chunk = Buffer.alloc(width);
          for (let offset = 0; offset < stdin.length; offset += width) {
            const length = stdin.copy(chunk, 0, offset, offset + width);
            yield chunk.subarray(0, length);
          }
        })(),
        stdout: { async write(bytes) { output.push(new Uint8Array(bytes)); } },
        stderr: { async write(bytes) { errors.push(new Uint8Array(bytes)); } },
        onInternalError(error) { throw error; },
      });
      assert.equal(result.exitCode, exitCode);
      assert.equal(Buffer.concat(errors).toString(), diagnostics);
      const fileOutput = args.some(arg => arg === "-ooutput");
      assert.equal(Buffer.concat(output).toString(), fileOutput ? "" : expected);
      if (fileOutput) assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), expected);
      for (const [name, value] of Object.entries(inputs)) {
        if (name !== "-") assert.equal(Buffer.from(await readFuseFile(fs, `/${name}`)).toString(), value);
      }
    } finally {
      await fs.destroy();
    }
  });
}
