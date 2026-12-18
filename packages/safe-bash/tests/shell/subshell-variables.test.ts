import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

for (const body of ["( : )", "( ( : ) )"]) test(`subshells do not copy unused scalars on each iteration: ${body}`, async (t) => {
  const { shell } = setup();
  const assign = Object.assign;
  let copies = 0;
  t.mock.method(Object, "assign", (target: object, ...sources: object[]) => {
    for (const source of sources) {
      if (source && "v0" in source && "v999" in source) copies++;
    }
    return assign(target, ...sources);
  });
  try {
    const result = await shell.exec(`${Array.from({ length: 1000 }, (_, i) => `v${i}=ok`).join(" ")}\nfor i in {1..40}; do ${body}; done; say "$i:$v0:$v999"`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "40:ok:ok\n");
    assert.ok(copies <= 1, `copied all unused scalars ${copies} times`);
  } finally { await shell.dispose(); }
});

test("subshell scalar assignments and unsets stay isolated across nested snapshots", async () => {
  const { shell } = setup();
  try {
    const result = await shell.exec(`
      value=parent gone=present
      for i in {1..3}; do
        value=$i
        ( say "$value:$gone"; value=child; unset gone; added=child;
          ( value=nested; gone=nested; unset added; say "$value:$gone:\${added-unset}" );
          say "$value:\${gone-unset}:$added" )
        say "$value:$gone:\${added-unset}"
      done
    `);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, [1, 2, 3].map(i => `${i}:present\nnested:nested:unset\nchild:unset:child\n${i}:present:unset\n`).join(""));
  } finally { await shell.dispose(); }
});

test("subshell option accessors follow their own state", async () => {
  const { shell } = setup();
  try {
    const result = await shell.exec(`
      set -u
      ( case $SHELLOPTS in *nounset*) say inherited;; esac
        set +u
        case $SHELLOPTS in *nounset*) say wrong;; *) say changed;; esac
        shopt -s nullglob
        ( case $BASHOPTS in *nullglob*) say nested;; esac ) )
      case $SHELLOPTS in *nounset*) say parent;; esac
      case $BASHOPTS in *nullglob*) say wrong;; *) say isolated;; esac
    `);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "inherited\nchanged\nnested\nparent\nisolated\n");
  } finally { await shell.dispose(); }
});
