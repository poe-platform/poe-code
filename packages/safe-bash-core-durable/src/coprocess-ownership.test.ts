import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, createDeviceFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded using Bash. Descriptor numbers are virtual; no host processes run here.
const cases = [
  {
    "name": "rebound slots",
    "source": "coproc worker { read -r x; }; saved=$worker_PID; eval \"exec ${worker[0]}</dev/null\"; ( [[ -e /dev/fd/${worker[0]} ]]; printf 'child:%s\\n' \"$?\" ); printf 'done\\n' >&${worker[1]}; wait \"$saved\"; [[ -e /dev/fd/63 ]]; printf 'parent:%s\\n' \"$?\"",
    "stdout": "child:1\nparent:1\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "copied descriptors and names",
    "source": "coproc worker { read -r x; }; saved=$worker_PID; exec 3<&${worker[0]}; eval \"exec ${worker[0]}<&3\"; ( [[ -p /dev/fd/${worker[0]} ]]; printf 'copyback:%s\\n' \"$?\" ); worker=(changed values); worker_PID=changed; printf 'done\\n' >&60; wait \"$saved\"; declare -p worker worker_PID; [[ -p /dev/fd/3 ]]; printf 'duplicate:%s\\n' \"$?\"",
    "stdout": "copyback:1\nduplicate:0\n",
    "stderr": "declare: worker: not found\ndeclare: worker_PID: not found\n",
    "status": 0
  },
  {
    "name": "scope ownership",
    "source": "f() { local worker=(old) worker_PID=old; coproc worker { read -r x; }; saved=$worker_PID; printf 'inside:%s:%s\\n' \"${worker[0]}\" \"${worker[1]}\"; }; f; printf 'outside:%s:%s\\n' \"${worker-unset}\" \"${worker_PID-unset}\"; printf 'done\\n' >&60; wait \"$saved\"; printf 'after:%s:%s\\n' \"${worker-unset}\" \"${worker_PID-unset}\"",
    "stdout": "inside:63:60\noutside:unset:unset\nafter:unset:unset\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "readonly cleanup",
    "source": "coproc worker { read -r x; }; saved=$worker_PID; readonly worker worker_PID; printf 'done\\n' >&${worker[1]}; wait \"$saved\"; printf 'vars:%s:%s\\n' \"${worker-unset}\" \"${worker_PID-unset}\"",
    "stdout": "vars:63:unset\n",
    "stderr": "worker: cannot unset: readonly variable\n",
    "status": 0
  },
  {
    "name": "nameref launch",
    "source": "target=(old); declare -n worker=target; coproc worker { read -r x; }; saved=$worker_PID; declare -p worker target; printf 'done\\n' >&${worker[1]}; wait \"$saved\"; printf 'after:%s:%s\\n' \"${worker-unset}\" \"${target-unset}\"",
    "stdout": "declare -n worker=\"target\"\ndeclare -a target=([0]=\"63\" [1]=\"60\")\nafter:unset:unset\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "quoted name",
    "source": "coproc 'worker' { read -r x; }; saved=$!; printf 'fds:%s:%s\\n' \"${worker[0]}\" \"${worker[1]}\"; printf 'done\\n' >&${worker[1]}; wait \"$saved\"",
    "stdout": "fds:63:60\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "readonly launch",
    "source": "readonly worker=old; coproc worker { printf child; read -r x; }; saved=$!; printf 'array:%s pid:%s\\n' \"$worker\" \"${worker_PID:+set}\"; printf 'done\\n' >&60; wait \"$saved\"; :",
    "stdout": "array:old pid:\n",
    "stderr": "worker: readonly variable\nworker: cannot unset: readonly variable\n",
    "status": 0
  },
  {
    "name": "readonly pid launch",
    "source": "readonly worker_PID=old; coproc worker { read -r x; }; saved=$!; printf 'array:%s:%s pid:%s\\n' \"${worker[0]}\" \"${worker[1]}\" \"$worker_PID\"; printf 'done\\n' >&60; wait \"$saved\"; :",
    "stdout": "array:63:60 pid:old\n",
    "stderr": "worker_PID: readonly variable\n",
    "status": 0
  },
  {
    "name": "scope descriptors",
    "source": "coproc worker { read -r x; }; pid=$worker_PID; exec 3<&${worker[0]} 4>&${worker[1]};\n( [[ -p /dev/fd/63 ]]; printf 'sub:%s:' \"$?\"; [[ -p /dev/fd/3 ]]; printf '%s\\n' \"$?\"; );\nresult=$( [[ -p /dev/fd/63 ]]; printf 'subst:%s:' \"$?\"; [[ -p /dev/fd/3 ]]; printf '%s' \"$?\"; ); printf '%s\\n' \"$result\";\nprintf 'done\\n' >&4; wait \"$pid\"; [[ -p /dev/fd/3 ]]; printf 'dup:%s\\n' \"$?\"; exec 3<&- 4>&-",
    "stdout": "sub:1:0\nsubst:0:0\ndup:0\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "end of input",
    "source": "coproc worker { printf 'ready\\n'; read -r x; printf 'eof:%s\\n' \"$?\"; }; pid=$worker_PID; exec 3<&${worker[0]}; exec 60>&-;\nread -r x <&3; printf '%s\\n' \"$x\"; read -r x <&3; printf '%s\\n' \"$x\"; wait \"$pid\"; exec 3<&-",
    "stdout": "ready\neof:1\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "broken output",
    "source": "coproc worker { read -r x; printf 'output'; }; pid=$worker_PID; exec 63<&-; printf 'done\\n' >&60; wait \"$pid\"; printf 'status:%s\\n' \"$?\"",
    "stdout": "status:141\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "terminate",
    "source": "coproc worker { read -r x; }; pid=$worker_PID; kill -TERM \"$pid\"; wait \"$pid\"; printf 'status:%s:%s\\n' \"$?\" \"${worker_PID-unset}\"",
    "stdout": "status:143:unset\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "pid reference",
    "source": "target=old; declare -n worker_PID=target; coproc worker { read -r x; }; pid=$!; [[ $worker_PID == \"$pid\" ]]; printf 'same:%s\\n' \"$?\"; printf 'done\\n' >&60; wait \"$pid\"; printf '%s:%s\\n' \"${worker_PID-unset}\" \"${target:+set}\"",
    "stdout": "same:0\nunset:set\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "associative name",
    "source": "declare -A worker=([x]=old); coproc worker { read -r x; }; pid=$!; declare -p worker; printf 'done\\n' >&60; wait \"$pid\"; :",
    "stdout": "declare -a worker=([0]=\"63\" [1]=\"60\")\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "occupied slots",
    "source": "exec 63</dev/null 60</dev/null; coproc worker { read -r x; }; pid=$worker_PID; printf 'fds:%s:%s\\n' \"${worker[0]}\" \"${worker[1]}\"; printf 'done\\n' >&${worker[1]}; wait \"$pid\"; exec 63<&- 60<&-",
    "stdout": "fds:62:58\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "default name",
    "source": "coproc { read -r x; }; pid=$COPROC_PID; printf 'fds:%s:%s\\n' \"${COPROC[0]}\" \"${COPROC[1]}\"; printf 'done\\n' >&${COPROC[1]}; wait \"$pid\"",
    "stdout": "fds:63:60\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "nested name expansion",
    "source": "coproc \"$(printf worker)\" { read -r x; }; pid=$worker_PID; printf 'done\\n' >&${worker[1]}; wait \"$pid\"; printf 'done:%s\\n' \"$?\"",
    "stdout": "done:0\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "multiple names",
    "source": "coproc a { read -r x; exit 3; }; first=$a_PID; coproc b { read -r x; exit 4; }; second=$b_PID; printf 'fds:%s:%s:%s:%s\\n' \"${a[0]}\" \"${a[1]}\" \"${b[0]}\" \"${b[1]}\"; printf 'done\\n' >&${a[1]}; wait \"$first\"; printf 'one:%s:%s:%s\\n' \"$?\" \"${a_PID:+set}\" \"${b_PID:+set}\"; printf 'done\\n' >&${b[1]}; wait \"$second\"; printf 'two:%s:%s\\n' \"$?\" \"${b_PID-unset}\"",
    "stdout": "fds:63:60:62:58\none:3:set:set\ntwo:4:unset\n",
    "stderr": "warning: execute_coproc: coproc [3:a] still exists\n",
    "status": 0
  },
  {
    "name": "array pid reference",
    "source": "declare -a target=(); i=2; declare -n worker_PID='target[i++]'; coproc worker { read -r x; }; pid=$!; [[ ${target[2]} == \"$pid\" ]]; printf 'same:%s:i:%s\\n' \"$?\" \"$i\"; printf 'done\\n' >&60; wait \"$pid\"; printf 'after:%s:%s\\n' \"${worker_PID-unset}\" \"${target[2]:+set}\"",
    "stdout": "same:0:i:3\nafter:unset:set\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "all low slots occupied",
    "source": "exec 3</dev/null 4</dev/null 5</dev/null 6</dev/null 7</dev/null 8</dev/null 9</dev/null 10</dev/null 11</dev/null 12</dev/null 13</dev/null 14</dev/null 15</dev/null 16</dev/null 17</dev/null 18</dev/null 19</dev/null 20</dev/null 21</dev/null 22</dev/null 23</dev/null 24</dev/null 25</dev/null 26</dev/null 27</dev/null 28</dev/null 29</dev/null 30</dev/null 31</dev/null 32</dev/null 33</dev/null 34</dev/null 35</dev/null 36</dev/null 37</dev/null 38</dev/null 39</dev/null 40</dev/null 41</dev/null 42</dev/null 43</dev/null 44</dev/null 45</dev/null 46</dev/null 47</dev/null 48</dev/null 49</dev/null 50</dev/null 51</dev/null 52</dev/null 53</dev/null 54</dev/null 55</dev/null 56</dev/null 57</dev/null 58</dev/null 59</dev/null 60</dev/null 61</dev/null 62</dev/null 63</dev/null; coproc worker { read -r x; }; pid=$worker_PID; printf 'fds:%s:%s\\n' \"${worker[0]}\" \"${worker[1]}\"; printf 'done\\n' >&${worker[1]}; wait \"$pid\"",
    "stdout": "fds:64:67\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "child exit trap",
    "source": "coproc worker { trap 'printf trap' EXIT; read -r x; exit 7; }; pid=$worker_PID; exec 3<&63; printf 'done\\n' >&60; read -r text <&3; wait \"$pid\"; printf 'status:%s:%s\\n' \"$?\" \"$text\"; exec 3<&-",
    "stdout": "status:7:trap\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "negated launch",
    "source": "! coproc worker { read -r x; }; printf 'start:%s\\n' \"$?\"; pid=$!; printf 'done\\n' >&60; wait \"$pid\"",
    "stdout": "start:1\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "nameref retarget before cleanup",
    "source": "target=(old); replacement=(keep); declare -n worker=target; coproc worker { read -r x; }; pid=$!; readfd=${worker[0]}; writefd=${worker[1]}; declare -n worker=replacement; printf 'done\\n' >&$writefd; wait \"$pid\"; printf 'target:%s:replacement:%s\\n' \"${target[0]}\" \"${replacement-unset}\"",
    "stdout": "target:63:replacement:unset\n",
    "stderr": "",
    "status": 0
  },
  {
    "source": "coproc a { read -r x; }; first=$a_PID; coproc b { read -r x; }; second=$b_PID; ( [[ -p /dev/fd/63 ]]; printf 'old:%s:' \"$?\"; [[ -p /dev/fd/62 ]]; printf 'new:%s\\n' \"$?\"; ); printf 'done\\n' >&60; wait \"$first\"; [[ -p /dev/fd/63 ]]; printf 'after:%s:%s\\n' \"$?\" \"${a_PID:+set}\"; printf 'done\\n' >&58; wait \"$second\"; exec 63<&- 60>&-",
    "stdout": "old:0:new:1\nafter:0:set\n",
    "stderr": "warning: execute_coproc: coproc [3:a] still exists\n",
    "status": 0,
    "name": "replaced coprocess ownership"
  },
  {
    "name": "array name reference",
    "source": "declare -n worker='target[2]'; coproc worker { read -r x; }; pid=$!; declare -p target worker; printf 'done\\n' >&60; wait \"$pid\"; :",
    "stdout": "declare -n worker=\"target[2]\"\n",
    "stderr": "`target[2]': not a valid identifier\ndeclare: target: not found\n",
    "status": 0
  },
  {
    "name": "unset name reference",
    "source": "declare -n worker; coproc worker { read -r x; }; pid=$!; declare -p worker; printf 'done\\n' >&60; wait \"$pid\"; :",
    "stdout": "declare -a worker=([0]=\"63\" [1]=\"60\")\n",
    "stderr": "warning: worker: removing nameref attribute\n",
    "status": 0
  },
  {
    "name": "circular local name",
    "source": "f(){ local worker=(outer); g(){ local -n worker=worker; coproc worker { read -r x; }; pid=$!; declare -p worker; printf 'done\\n' >&60; wait \"$pid\"; }; g; declare -p worker; }; f",
    "stdout": "declare -n worker=\"worker\"\ndeclare -a worker=([0]=\"outer\")\n",
    "stderr": "local: warning: worker: circular name reference\nwarning: worker: circular name reference\nwarning: worker: circular name reference\nwarning: worker: circular name reference\nwarning: worker: circular name reference\nwarning: worker: circular name reference\nwarning: worker: circular name reference\n",
    "status": 0
  },
  {
    "name": "nested child slots",
    "source": "coproc worker { read -r x; }; pid=$!; exec 3<&63; text=$( ( [[ -p /dev/fd/63 ]]; printf '%s:' \"$?\"; [[ -p /dev/fd/3 ]]; printf '%s' \"$?\"; ) ); printf '%s\\n' \"$text\"; printf 'done\\n' >&60; wait \"$pid\"; exec 3<&-",
    "stdout": "1:0\n",
    "stderr": "",
    "status": 0
  },
  {
    "name": "new coprocess inside substitution",
    "source": "coproc a { read -r x; }; first=$!; text=$(coproc b { read -r x; }; second=$!; ( [[ -p /dev/fd/63 ]]; printf 'old:%s:' \"$?\"; [[ -p /dev/fd/62 ]]; printf 'new:%s' \"$?\"; ); printf 'done\\n' >&${b[1]}; wait \"$second\"); printf '%s\\n' \"$text\"; printf 'done\\n' >&${a[1]}; wait \"$first\"",
    "stdout": "old:0:new:1\n",
    "stderr": "warning: execute_coproc: coproc [3:a] still exists\n",
    "status": 0
  }
] ;

for (const fixture of cases) test(`coprocess ownership: ${fixture.name}`, async () => {
  const fs = createDeviceFuseFileSystem(createMemoryFuseFileSystem()), commands = new CommandRegistry([createPrintfCommand()]);
  try {
    let execution = new DurableExecution(fixture.source, { fs, commands });
    for (let count = 0; count < 3000 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      try { execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, invocations: execution.invocations, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }); }
      catch (error) { throw new Error(`Restore after ${event.kind} (${event.sequence})`, { cause: error }); }
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
    assert.equal(execution.result.exitCode, fixture.status);
    const snapshot = JSON.parse(execution.snapshot());
    assert.deepEqual(snapshot.tasks, {}); assert.deepEqual(snapshot.pipes, {});
    assert.deepEqual(snapshot.retainedEndpoints, []);
  } finally { await fs.destroy(); }
});
