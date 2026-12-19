import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

for (const key of ["k".repeat(2048), "é😀".repeat(256)]) {
  test(`repeated associative reads reuse a ${key.length}-character key identity per execution`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const encode = TextEncoder.prototype.encode;
    let encodes = 0;
    t.mock.method(TextEncoder.prototype, "encode", function (this: TextEncoder, input?: string) {
      if (input === key) encodes++;
      return encode.call(this, input);
    });
    const source = `declare -A a; k='${key}'; a[$k]=value; for ((i=0;i<100;i++)); do x="\${a[$k]}"; done; say "$i $x"`;
    for (let execution = 0; execution < 3; execution++) {
      encodes = 0;
      const result = await shell.exec(source);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "100 value\n");
      assert.equal(encodes, 2, `execution ${execution} must encode only the assignment and first read`);
    }
  });
}

test("cached associative identities follow changing keys and live map entries", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec(`
    declare -A a
    first='${"x".repeat(128)}'; second='${"y".repeat(128)}'
    a[$first]=first; a[$second]=second; k=$first
    for ((i=0;i<3;i++)); do
      before="\${a[$k]}"
      a[$k]=updated
      after="\${a[$k]}"
      unset 'a[$k]'
      missing="\${a[$k]}"
      a[$k]=restored
      restored="\${a[$k]}"
      say "$before|$after|$missing|$restored"
      k=$second
    done
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "first|updated||restored\nsecond|updated||restored\nrestored|updated||restored\n");
});

test("associative identity reuse keeps raw byte keys distinct from Unicode", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec(`
    declare -A a
    prefix='${"x".repeat(128)}'
    unicode=$prefix'�'; raw=$prefix$'\\377'; other=$prefix$'\\376'
    a[$unicode]=unicode; a[$raw]=raw; a[$other]=other
    for ((i=0;i<3;i++)); do
      k=$unicode; u="\${a[$k]}"
      k=$raw; r="\${a[$k]}"
      k=$other; o="\${a[$k]}"
      say "$u $r $o"
    done
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "unicode raw other\n".repeat(3));
});
