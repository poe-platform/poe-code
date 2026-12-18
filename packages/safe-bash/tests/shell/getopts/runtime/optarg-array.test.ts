import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "../../helpers.js";

for (const bounded of [false, true]) {
  for (const declaration of ["declare -a", "declare -A"]) {
    for (const [args, expected] of [
      ["", "status=1 option=? value=none count=0 tail=none\n"],
      ["-a", "status=0 option=a value=none count=2 tail=tail\n"],
    ] as const) {
      test(`getopts clears array OPTARG at EOF but retains flag slots (${declaration}, args=${args}, bounded=${bounded})`, async () => {
        const { shell } = setup(bounded ? { limits: { maxExpansionBytes: 4096 } } : {});
        try {
          const result = await shell.exec(`${declaration} OPTARG=([0]=stale [1]=tail)
set -- -b data ${args}
getopts ab: x
getopts ab: x
say "status=$? option=$x value=\${OPTARG-none} count=\${#OPTARG[@]} tail=\${OPTARG[1]-none}"`);
          assert.equal(result.stdout, expected);
          assert.equal(result.stderr, "");
          assert.equal(result.exitCode, 0);
        } finally { await shell.dispose(); }
      });
    }
  }
}

for (const declaration of ["declare -a", "declare -A"]) {
  test(`unset OPTARG slots survive copies and snapshots (${declaration})`, async () => {
    const { shell } = setup();
    try {
      const session = shell.createSession();
      const initial = await session.exec(`${declaration} OPTARG=([0]=stale [1]=tail)
getopts a x -a`);
      assert.equal(initial.exitCode, 0, initial.stderr);
      const snapshot = JSON.parse(JSON.stringify(session.state));
      const source = `OPTARG[1]=kept
say "\${OPTARG-none}:\${OPTARG[0]-none}:\${#OPTARG[@]}:\${OPTARG[1]}"
OPTARG=new
say "\${OPTARG-none}:\${#OPTARG[@]}:\${OPTARG[1]}"`;
      for (const result of [await session.exec(source), await shell.exec(source, { state: snapshot })]) {
        assert.equal(result.stdout, "none:none:2:kept\nnew:2:kept\n");
        assert.equal(result.stderr, "");
        assert.equal(result.exitCode, 0);
      }
    } finally { await shell.dispose(); }
  });
}
