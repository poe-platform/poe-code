import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash stdin results. Identities are compared inside the shell so the
// fixtures are independent of host PIDs. Diagnostics omit source-line prefixes.
const cases = [
  {
    "source": "root=$$; current=$BASHPID; parent=$PPID; [[ $root == \"$current\" ]] && printf root\\\\n; ( [[ $$ == \"$root\" ]] && printf dollar\\\\n; [[ $BASHPID != \"$current\" ]] && printf child\\\\n; [[ $PPID == \"$parent\" ]] && printf parent\\\\n )",
    "stdout": "root\ndollar\nchild\nparent\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$BASHPID; value=$( [[ $BASHPID != \"$root\" ]] && printf child; [[ $$ == \"$root\" ]] && printf dollar ); printf \"%s\\n\" \"$value\"",
    "stdout": "childdollar\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "pid=$BASHPID; BASHPID=99; [[ $BASHPID == \"$pid\" ]] && printf ignored; unset BASHPID; BASHPID=77; printf \":%s\\n\" \"$BASHPID\"",
    "stdout": "ignored:77\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "pid=$BASHPID; f(){ local BASHPID=99; printf \"%s\\n\" \"$BASHPID\"; }; f; [[ $BASHPID == \"$pid\" ]] && printf restored",
    "stdout": "99\nrestored",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$BASHPID; child=$(BASHPID=99; printf \"%s\" \"$BASHPID\"); [[ $child != \"$root\" && $child != 99 ]] && printf child",
    "stdout": "child",
    "stderr": "",
    "status": 0
  },
  {
    "source": "parent=$PPID; (PPID=99); printf \"%s\\n\" \"$?\"; [[ $PPID == \"$parent\" ]] && printf restored",
    "stdout": "1\nrestored",
    "stderr": "PPID: readonly variable\n",
    "status": 0
  },
  {
    "source": "parent=$PPID; f(){ local PPID=99; printf \"%s\\n\" \"$?\"; }; f; [[ $PPID == \"$parent\" ]] && printf restored",
    "stdout": "1\nrestored",
    "stderr": "local: PPID: readonly variable\n",
    "status": 0
  },
  {
    "source": "root=$BASHPID; { [[ $BASHPID != \"$root\" ]] && printf stage; } | { read -r value; [[ $BASHPID != \"$root\" ]] && printf \"%s:stage\\n\" \"$value\"; }",
    "stdout": "stage:stage\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"%s\\n\" parent' USR1; (trap 'printf \"%s\\n\" child' USR1; kill -USR1 $$; printf \"%s\\n\" after); printf \"%s\\n\" end",
    "stdout": "after\nparent\nend\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"%s\\n\" parent' USR1; (trap 'printf \"%s\\n\" child' USR1; kill -USR1 \"$BASHPID\"; printf \"%s\\n\" after); printf \"%s\\n\" end",
    "stdout": "child\nafter\nend\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"%s\\n\" parent' USR1; value=$(trap 'printf \"%s\\n\" child' USR1; kill -USR1 $$; printf after); printf 'value=%s\\n' \"$value\"",
    "stdout": "parent\nvalue=after\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"%s\\n\" parent' USR1; value=$(trap 'printf \"%s\\n\" child' USR1; kill -USR1 \"$BASHPID\"; printf after); printf 'value=%s\\n' \"$value\"",
    "stdout": "value=child\nafter\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$$; parent=$PPID; { [[ $$ == \"$root\" ]] && printf dollar; [[ $BASHPID != \"$root\" ]] && printf child; [[ $PPID == \"$parent\" ]] && printf parent; } & wait",
    "stdout": "dollarchildparent",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$$; { printf '%s\\n' \"$BASHPID\"; } | { read -r child; [[ $BASHPID != \"$root\" && $BASHPID != \"$child\" ]] && printf distinct; }",
    "stdout": "distinct",
    "stderr": "",
    "status": 0
  },
  {
    "source": "printf \"%s:%s\\n\" \"${BASHPID@a}\" \"${PPID@a}\"",
    "stdout": "i:ir\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "pid=$BASHPID; BASHPID+=99; [[ $BASHPID == \"$pid\" ]] && printf kept",
    "stdout": "kept",
    "stderr": "",
    "status": 0
  },
  {
    "source": "pid=$BASHPID; read BASHPID <<<99; [[ $BASHPID == \"$pid\" ]] && printf kept",
    "stdout": "kept",
    "stderr": "",
    "status": 0
  },
  {
    "source": "pid=$BASHPID; printf -v BASHPID %s 99; [[ $BASHPID == \"$pid\" ]] && printf kept",
    "stdout": "kept",
    "stderr": "",
    "status": 0
  },
  {
    "source": "pid=$BASHPID; declare -n target=BASHPID; target=99; [[ $BASHPID == \"$pid\" ]] && printf kept",
    "stdout": "kept",
    "stderr": "",
    "status": 0
  },
  {
    "source": "pid=$BASHPID; printf \"%s\\n\" \"$(( BASHPID=99 ))\"; [[ $BASHPID == \"$pid\" ]] && printf kept",
    "stdout": "99\nkept",
    "stderr": "",
    "status": 0
  },
  {
    "source": "pid=$BASHPID; declare +i BASHPID; BASHPID=99; [[ $BASHPID == \"$pid\" ]] && printf kept; printf \":%s\\n\" \"${BASHPID@a}\"",
    "stdout": "kept:i\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "pid=$BASHPID; f(){ printf \"%s\\n\" \"$BASHPID\"; }; BASHPID=99 f; [[ $BASHPID == \"$pid\" ]] && printf restored",
    "stdout": "99\nrestored",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -a BASHPID=(99 88); declare -p BASHPID",
    "stdout": "declare -ai BASHPID=([0]=\"99\" [1]=\"88\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "declare -A BASHPID=([key]=99); declare -p BASHPID",
    "stdout": "declare -Ai BASHPID=([key]=\"99\" )\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "pid=$BASHPID; unset \"BASHPID[0]\"; BASHPID=99; printf \"%s\\n\" \"$BASHPID\"",
    "stdout": "99\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "pid=$BASHPID; f(){ local BASHPID; printf \"%s\\n\" \"${BASHPID-unset}\"; BASHPID=99; }; f; [[ $BASHPID == \"$pid\" ]] && printf restored",
    "stdout": "unset\nrestored",
    "stderr": "",
    "status": 0
  },
  {
    "source": "pid=$BASHPID; readonly BASHPID; ( [[ $BASHPID != \"$pid\" ]] && printf child ); [[ $BASHPID == \"$pid\" ]] && printf root",
    "stdout": "childroot",
    "stderr": "",
    "status": 0
  },
  {
    "source": "unset PPID; printf \"%s\\n\" \"$?\"; declare +r PPID; printf \"%s\\n\" \"$?\"",
    "stdout": "1\n1\n",
    "stderr": "unset: PPID: cannot unset: readonly variable\ndeclare: PPID: readonly variable\n",
    "status": 0
  },
  {
    "source": "PPID=99 :; printf \"%s\\n\" \"$?\"",
    "stdout": "0\n",
    "stderr": "PPID: readonly variable\n",
    "status": 0
  },
  {
    "source": "declare -a PPID=(99); printf \"%s\\n\" \"$?\"",
    "stdout": "",
    "stderr": "PPID: readonly variable\n",
    "status": 1
  },
  {
    "source": "root=$$; [[ ${$} == \"$root\" && ${$:-fallback} == \"$root\" && ${$+set} == set ]] && printf scalar",
    "stdout": "scalar",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$$; [[ ${#$} == ${#root} && ${$@Q} == ${root@Q} ]] && printf transforms",
    "stdout": "transforms",
    "stderr": "",
    "status": 0
  },
  {
    "source": "ref='$'; [[ ${!ref} == $$ ]] && printf indirect",
    "stdout": "indirect",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$$; [[ ${$:0:1} == ${root:0:1} && ${$//?/x} == ${root//?/x} ]] && printf patterns",
    "stdout": "patterns",
    "stderr": "",
    "status": 0
  },
  {
    "source": "printf \"%s:%s\\n\" \"${$@a}\" \"${$@A}\"",
    "stdout": ":\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "[[ ${$,,} == $$ && ${$^^} == $$ ]] && printf case",
    "stdout": "case",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$$; ( [[ $$ == \"$root\" ]] && printf outer; ( [[ $$ == \"$root\" ]] && printf inner ) )",
    "stdout": "outerinner",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$BASHPID; parent=$PPID; ( child=$BASHPID; ( [[ $BASHPID != \"$child\" && $BASHPID != \"$root\" && $PPID == \"$parent\" ]] && printf nested ) )",
    "stdout": "nested",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$BASHPID; shopt -s lastpipe; : | { [[ $BASHPID == \"$root\" ]] && printf parent; }",
    "stdout": "parent",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$BASHPID; set -m; shopt -s lastpipe; : | { [[ $BASHPID != \"$root\" ]] && printf child; }",
    "stdout": "child",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$BASHPID; f(){ [[ $BASHPID == \"$root\" ]] && printf function; }; f; eval '[[ $BASHPID == \"$root\" ]] && printf eval'",
    "stdout": "functioneval",
    "stderr": "",
    "status": 0
  },
  {
    "source": "n=0; printf \"%s\\n\" \"$((n++))\" | printf \"%s\\n\" \"$((n++))\"; printf \"n=%s\\n\" \"$n\"",
    "stdout": "0\nn=0\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "pid=$BASHPID; printf \"%s\\n\" \"$BASHPID\" | { read -r value; [[ $value == \"$pid\" ]] && printf parent || printf child; }",
    "stdout": "child",
    "stderr": "",
    "status": 0
  },
  {
    "source": "pid=$BASHPID; f(){ [[ $BASHPID == \"$pid\" ]] && printf parent || printf child; }; f | { read -r value; printf \"%s\\n\" \"$value\"; }",
    "stdout": "child\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "n=0; printf \"%s\\n\" \"${n:=1}\" | :; printf \"n=%s\\n\" \"$n\"",
    "stdout": "n=0\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "unset n; printf \"%s\\n\" \"${n:=1}\" | :; printf \"n=%s\\n\" \"${n-unset}\"",
    "stdout": "n=unset\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "pid=$BASHPID; { [[ $BASHPID == \"$pid\" ]] && printf parent || printf child; } | { read -r value; printf \"%s\\n\" \"$value\"; }",
    "stdout": "child\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf \"%s\\n\" parent' USR1; (trap 'printf \"%s\\n\" child' USR1; kill -USR1 0; printf \"%s\\n\" after); printf \"%s\\n\" end",
    "stdout": "child\nafter\nparent\nend\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$$; trap 'printf \"%s\\n\" parent' USR1; (trap 'printf \"%s\\n\" child' USR1; kill -USR1 -- -\"$root\"; printf \"%s\\n\" after); printf \"%s\\n\" end",
    "stdout": "child\nafter\nparent\nend\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$$; set -m; trap 'printf \"%s\\n\" parent' USR1; (trap 'printf \"%s\\n\" child' USR1; kill -USR1 -- -\"$root\"; printf \"%s\\n\" after); printf \"%s\\n\" end",
    "stdout": "after\nparent\nend\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$$; f(){ local BASHPID=99; (printf '%s\\n' \"$BASHPID\"); }; f; [[ $BASHPID == \"$root\" ]] && printf restored",
    "stdout": "99\nrestored",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$$; unset BASHPID; (printf '%s:%s\\n' \"${BASHPID-unset}\" \"${$:+dollar}\"); printf '%s\\n' \"${BASHPID-unset}\"",
    "stdout": "unset:dollar\nunset\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$$; f(){ local BASHPID; (printf '%s\\n' \"${BASHPID-unset}\"); }; f; [[ $BASHPID == \"$root\" ]] && printf restored",
    "stdout": "unset\nrestored",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$BASHPID; { (trap 'printf exit' EXIT; kill -KILL \"$BASHPID\"; printf wrong); } 2>/discard; printf ':%s\\n' \"$?\"; [[ $BASHPID == \"$root\" ]] && printf parent",
    "stdout": ":137\nparent",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$BASHPID; { (trap 'printf exit' EXIT; kill -TERM \"$BASHPID\"; printf wrong); } 2>/discard; printf ':%s\\n' \"$?\"; [[ $BASHPID == \"$root\" ]] && printf parent",
    "stdout": "exit:143\nparent",
    "stderr": "",
    "status": 0
  },
  {
    "source": "(trap 'printf handled' TERM; kill -TERM \"$BASHPID\"; printf after); printf end",
    "stdout": "handledafterend",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf rootexit' EXIT; (kill -TERM $$; printf child); printf wrong",
    "stdout": "childrootexit",
    "stderr": "",
    "status": 143
  },
  {
    "source": "root=$BASHPID; old=$(printf '%s' \"$BASHPID\"); kill -0 \"$old\" 2>/discard; printf '%s\\n' \"$?\"; ( [[ $BASHPID != \"$old\" && $BASHPID != \"$root\" ]] && printf unique )",
    "stdout": "1\nunique",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$BASHPID; f(){ eval '( [[ $BASHPID != \"$root\" && $$ == \"$root\" ]] && printf dynamic )'; }; f; [[ $BASHPID == \"$root\" ]] && printf parent",
    "stdout": "dynamicparent",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$BASHPID; shopt -s expand_aliases\nalias identity='( [[ $BASHPID != \"$root\" && $$ == \"$root\" ]] && printf alias )'\nidentity\n[[ $BASHPID == \"$root\" ]] && printf parent",
    "stdout": "aliasparent",
    "stderr": "",
    "status": 0
  },
  {
    "source": "trap 'printf outer' USR1; (here=$BASHPID; trap 'printf middle' USR1; (kill -USR1 \"$here\"; kill -USR1 $$; printf inner); printf after); printf end",
    "stdout": "innermiddleafterouterend",
    "stderr": "",
    "status": 0
  },
  {
    "source": "pid=$BASHPID; declare -n ref=BASHPID; ref=99; [[ $ref == \"$pid\" ]] && printf special; unset -n ref; ( [[ $BASHPID != \"$pid\" ]] && printf child )",
    "stdout": "specialchild",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$$; readonly BASHPID; ( [[ $BASHPID != \"$root\" ]] && printf child; unset BASHPID ); printf ':%s' \"$?\"",
    "stdout": "child:1",
    "stderr": "unset: BASHPID: cannot unset: readonly variable\n",
    "status": 0
  },
  {
    "source": "root=$$; export BASHPID; cached=$(printenv BASHPID); [[ $cached == \"$root\" ]] && printf cached; value=$( : \"$BASHPID\"; printenv BASHPID; : ); [[ $value != \"$root\" ]] && printf refreshed",
    "stdout": "cached",
    "stderr": "",
    "status": 1
  },
  {
    "source": "root=$$; export BASHPID; (cached=$(printenv BASHPID); [[ $cached == \"$root\" ]] && printf cached; : \"$BASHPID\"; cached=$(printenv BASHPID); [[ $cached != \"$root\" ]] && printf refreshed)",
    "stdout": "cached",
    "stderr": "",
    "status": 1
  },
  {
    "source": "root=$$; export BASHPID; ( : \"$BASHPID\"; value=$(printenv BASHPID); [[ $value == \"$root\" ]] && printf root || printf child )",
    "stdout": "child",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$$; export BASHPID; ( : \"$BASHPID\"; export BASHPID; value=$(printenv BASHPID); [[ $value == \"$root\" ]] && printf root || printf child )",
    "stdout": "child",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$$; export BASHPID; ( : \"$BASHPID\"; BASHPID=99; value=$(printenv BASHPID); [[ $value == \"$root\" ]] && printf root || printf child )",
    "stdout": "child",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$$; export BASHPID; ( : \"$BASHPID\"; export -n BASHPID; export BASHPID; value=$(printenv BASHPID); [[ $value == \"$root\" ]] && printf root || printf child )",
    "stdout": "child",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$$; ( : \"$BASHPID\"; export BASHPID; value=$(printenv BASHPID); [[ $value == \"$root\" ]] && printf root || printf child )",
    "stdout": "child",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$$; export BASHPID; ( BASHPID=$BASHPID; value=$(printenv BASHPID); [[ $value == \"$root\" ]] && printf root || printf child )",
    "stdout": "child",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$$; export BASHPID; : \"$(printenv BASHPID)\"; ( : \"$BASHPID\"; value=$(printenv BASHPID); [[ $value == \"$root\" ]] && printf root || printf child )",
    "stdout": "root",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$$; export BASHPID; : \"$(printenv BASHPID)\"; ( : \"$BASHPID\"; export BASHPID; value=$(printenv BASHPID); [[ $value == \"$root\" ]] && printf root || printf child )",
    "stdout": "root",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$$; export BASHPID; : \"$(printenv BASHPID)\"; ( : \"$BASHPID\"; BASHPID=99; value=$(printenv BASHPID); [[ $value == \"$root\" ]] && printf root || printf child )",
    "stdout": "child",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$$; export BASHPID; : \"$(printenv BASHPID)\"; ( : \"$BASHPID\"; export -n BASHPID; export BASHPID; value=$(printenv BASHPID); [[ $value == \"$root\" ]] && printf root || printf child )",
    "stdout": "root",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$$; export BASHPID; : \"$(printenv BASHPID)\"; ( : \"$BASHPID\"; declare -i BASHPID; value=$(printenv BASHPID); [[ $value == \"$root\" ]] && printf root || printf child )",
    "stdout": "root",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$$; export BASHPID; : \"$(printenv BASHPID)\"; ( BASHPID=$BASHPID; value=$(printenv BASHPID); [[ $value == \"$root\" ]] && printf root || printf child )",
    "stdout": "child",
    "stderr": "",
    "status": 0
  },
  {
    "source": "root=$$; export BASHPID; : \"$(printenv BASHPID)\"; ( : \"$BASHPID\"; export BASHPID=99; value=$(printenv BASHPID); [[ $value == \"$root\" ]] && printf root || printf child )",
    "stdout": "child",
    "stderr": "",
    "status": 0
  }
];
for (const [index, fixture] of cases.entries()) for (const restore of [false, true]) test(`process identity ${index}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([createPrintfCommand(), { name: 'printenv', execute: async context => {
    const value = context.env[context.args[0]!];
    if (value === undefined) return { exitCode: 1 };
    await context.stdout.write(new TextEncoder().encode(value + '\n')); return { exitCode: 0 };
  } }]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands, limits: { maxPipelineBytes: 2 } });
    for (let count = 0; count < 1500 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      if (restore) execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
  } finally { await fs.destroy(); }
});
