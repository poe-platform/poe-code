import test from "node:test";
import assert from "node:assert/strict";
import { setup } from "../shell/helpers.js";
import { soxCommands } from "../../src/commands/sox/index.js";

// Recorded from two SoX 14.4.2 builds; normalize only the executable path.
const usage = "sox:      SoX v14.4.2\n\nUsage: soxi [-V[level]] [-T] [-t|-r|-c|-s|-d|-D|-b|-B|-p|-e|-a] infile1 ...\n\n-V[n]\tIncrement or set verbosity level (default is 2)\n-T\tWith -s, -d or -D, display the total across all given files\n\n-t\tShow detected file-type\n-r\tShow sample-rate\n-c\tShow number of channels\n-s\tShow number of samples (0 if unavailable)\n-d\tShow duration in hours, minutes and seconds (0 if unavailable)\n-D\tShow duration in seconds (0 if unavailable)\n-b\tShow number of bits per sample (0 if not applicable)\n-B\tShow the bitrate averaged over the whole file (0 if unavailable)\n-p\tShow estimated sample precision in bits\n-e\tShow the name of the audio encoding\n-a\tShow file comments (annotations) if available\n\nWith no options, as much information as is available is shown for\neach given file.\n";

test("bundled inspection help preserves both channels within a small shell memory budget", async () => {
  const { fs, shell } = setup({ cwd: "/" });
  shell.use(soxCommands());
  let reads = 0;
  try {
    const result = await shell.exec("sox --i --help", {
      limits: { maxMemoryBytes: 1024 * 1024 },
      stdin: (async function* () { reads++; yield new Uint8Array([0]); })()
    });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "Usage: soxi [-V[level]] [-T] [-t|-r|-c|-s|-d|-D|-b|-B|-p|-e|-a] FILE...\n");
    assert.equal(result.stderr, "sox WARN getopt: option `-' not recognized\n");
    assert.equal(reads, 0);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("bundled sox --i prints inspection usage without consuming stdin", async () => {
  const { fs, shell } = setup({ cwd: "/" });
  shell.use(soxCommands());
  let reads = 0;
  try {
    const result = await shell.exec("sox --i", {
      stdin: (async function* () {
        reads++;
        yield new Uint8Array([0]);
      })()
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, usage);
    assert.equal(result.stderr, "");
    assert.equal(reads, 0);

    const alias = await shell.exec("sox --info");
    assert.equal(alias.exitCode, 0, alias.stderr);
    assert.equal(alias.stdout, usage);
    assert.equal(alias.stderr, "");

    const conversion = await shell.exec("sox");
    assert.notEqual(conversion.exitCode, 0);
    assert.ok(!conversion.stdout.includes("Usage: soxi"));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
