import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { setup } from "./helpers.js";

test("cached eval patterns release subjects when shells are disposed", () => {
  execFileSync(process.execPath, ["--expose-gc", "--import", "tsx", "--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { setup } from ${JSON.stringify(new URL("./helpers.ts", import.meta.url).href)};
    async function batch(first, length) {
      for (let id = first; id < first + 32; id++) {
        const { shell } = setup();
        try {
          const result = await shell.exec("eval '[[ $x =~ ^Z$ ]] || : # " + id + "'; say done", {
            state: { cwd: "/", variables: { x: "A".repeat(length) + id } },
          });
          assert.equal(result.exitCode, 0);
          assert.equal(result.stderr, "");
          assert.equal(result.stdout, "done\\n");
        } finally { await shell.dispose(); }
      }
      await new Promise(resolve => setImmediate(resolve));
      global.gc();
      global.gc();
      return process.memoryUsage().heapUsed;
    }
    const control = await batch(0, 64);
    const large = await batch(0, 512 * 1024);
    const small = await batch(32, 64);
    for (const retained of [large - control, small - control]) {
      assert.ok(retained < 4 * 1024 * 1024, "cached eval patterns retained " + retained + " bytes");
    }
  `], { stdio: "pipe" });
});

test("repeated cached eval matches refresh captures after changes and misses", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    for x in ab ab ac ac no no ab; do
      eval '[[ $x =~ ^(a)([bc])$ ]]';
      say "$?:<\${BASH_REMATCH[0]}>:<\${BASH_REMATCH[1]}>:<\${BASH_REMATCH[2]}>";
    done
    for change in keep overwrite unset alternate; do
      eval '[[ ab =~ ^(a)(b)$ ]]';
      case $change in
        overwrite) BASH_REMATCH[1]=changed;;
        unset) unset BASH_REMATCH;;
        alternate) [[ z =~ ^(z)$ ]];;
      esac
      eval '[[ ab =~ ^(a)(b)$ ]]';
      say "$?:<\${BASH_REMATCH[0]}>:<\${BASH_REMATCH[1]}>:<\${BASH_REMATCH[2]}>";
    done
  `);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, [
    "0:<ab>:<a>:<b>", "0:<ab>:<a>:<b>",
    "0:<ac>:<a>:<c>", "0:<ac>:<a>:<c>",
    "1:<>:<>:<>", "1:<>:<>:<>",
    ...Array(5).fill("0:<ab>:<a>:<b>"), "",
  ].join("\n"));
});

test("repeated cached eval matches use the current variable pattern", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    for pattern in '^(a)(b)$' '^(ab)$' '^Z$' '^(ab)$'; do
      eval '[[ ab =~ $pattern ]]';
      say "$?:<\${BASH_REMATCH[0]}>:<\${BASH_REMATCH[1]}>:<\${BASH_REMATCH[2]}>";
    done
  `);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "0:<ab>:<a>:<b>\n0:<ab>:<ab>:<>\n1:<>:<>:<>\n0:<ab>:<ab>:<>\n");
});
