import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import { test } from "node:test";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

for (const options of ["", "extglob", "nocasematch", "extglob nocasematch"]) {
  test(`literal case alternatives stay synchronous with ${options || "default options"}`, async context => {
    const counts: number[] = [];
    for (const size of [20, 500]) {
      const { shell } = setup();
      const patterns = Array.from({ length: size }, (_, index) => `item${index}`).join("|");
      let promises = 0;
      const hook = createHook({ init(_id, type) { if (type === "PROMISE") promises++; } });
      try {
        hook.enable();
        const result = await shell.exec(`${options ? `shopt -s ${options}; ` : ""}x=absent; for ((i=0;i<3;i++)); do case "$x" in ${patterns}) break;; *) :;; esac; done; say "$i"`);
        hook.disable();
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, "3\n");
        counts.push(promises);
      } finally { hook.disable(); await shell.dispose(); }
    }
    context.diagnostic(`20 and 500 alternatives: ${counts.join(", ")} promises`);
    assert.ok(counts[1]! < counts[0]! + 1024, `per-alternative promises: ${counts.join(", ")}`);
  });
}

test("literal case matching observes option changes on reused clauses", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    for option in -u -s -u -s; do
      shopt "$option" nocasematch extglob
      for value in Item7 ITEM7 absent; do
        case "$value" in Item7) say match;; *) say miss;; esac
      done
    done
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "match\nmiss\nmiss\nmatch\nmatch\nmiss\n".repeat(2));
});

test("case options retain quoting, dynamic patterns, Unicode and extended patterns", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    shopt -s extglob nocasematch
    case ITEM7 in 'item7') say quoted;; esac
    case 'A*' in 'a*') say literal;; esac
    case ABC in 'a*') say wrong;; a*) say wildcard;; esac
    case K in K) say unicode;; esac
    pattern='@(foo|bar)'
    case BAR in absent|$pattern) say dynamic;; esac
    case Foo in absent|@(foo|bar)) say extended;; esac
    case FOOD in absent|f+(o)d) say repeated;; esac
    case other in absent|!(foo|bar)) say negated;; esac
    case foo in absent|$(say FOO)) say substitution;; esac
    case FOO in foo) say first;;& FOO) say second;& absent) say fallthrough;; esac
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "quoted\nliteral\nwildcard\nunicode\ndynamic\nextended\nrepeated\nnegated\nsubstitution\nfirst\nsecond\nfallthrough\n");
});

for (const options of ["extglob", "nocasematch", "extglob nocasematch"]) {
  test(`literal case alternatives enforce cumulative work limits with ${options}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    let calls = 0;
    shell.register({ name: "observe", execute() { calls++; return { exitCode: 0 }; } });
    const patterns = Array.from({ length: 500 }, (_, index) => `item${index}`).join("|");
    await assert.rejects(shell.exec(`shopt -s ${options}; case absent in ${patterns}) observe;; *) observe;; esac`, {
      limits: { maxExpansionBytes: 4096 },
    }), error => error instanceof ShellLimitError && error.limit === "maxExpansionBytes");
    assert.equal(calls, 0);
  });
}

test("literal case loops remain cancellable with both options enabled", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const controller = new AbortController();
  const patterns = Array.from({ length: 500 }, (_, index) => `item${index}`).join("|");
  const pending = shell.exec(`shopt -s extglob nocasematch; while :; do case absent in ${patterns}) break;; *) :;; esac; done`, { signal: controller.signal });
  const timer = setTimeout(() => controller.abort(false), 0);
  try { await assert.rejects(pending, error => error === false); }
  finally { clearTimeout(timer); }
});
