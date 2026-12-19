import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

test("small indexed array joins do not probe holes", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const has = Map.prototype.has;
  const counts: number[] = [];
  for (const last of [1, 512, 1024, 2047]) {
    let probes = 0;
    Map.prototype.has = function (key) {
      if (this.size === 2 && typeof key === "number" && has.call(this, 0) && has.call(this, last)) probes++;
      return has.call(this, key);
    };
    try {
      const result = await shell.exec(`a=([${last}]=last [0]=first); for ((i=0;i<16;i++)); do x="\${a[*]}"; done; say "$i $x"`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "16 first last\n");
    } finally {
      Map.prototype.has = has;
    }
    counts.push(probes);
  }
  context.diagnostic(`map probes at maximum indices 1, 512, 1024, 2047: ${counts}`);
  assert.ok(counts.every(count => count <= counts[0]!), `sparse joins must not scan holes: ${counts}`);
});

for (const [name, source, expected] of [
  ["out-of-order insertion and empty elements", 'a=([2047]=last [10]="" [0]=first); x="${a[*]}"; keys="${!a[*]}"; say "$keys:$x"', "0 10 2047:first  last\n"],
  ["removal and reinsertion", 'a=([2047]=last [10]=middle [0]=first); x="${a[*]}"; unset "a[10]"; x="${a[*]}"; say "$x"; a[5]=new; x="${a[*]}"; say "$x"; unset "a[2047]"; x="${a[*]}"; say "$x"', "first last\nfirst new last\nfirst new\n"],
  ["IFS changes", 'a=([2047]=last [10]="" [0]=first); for IFS in : "" "💡rest"; do x="${a[*]}"; say "$x"; done; unset IFS; x="${a[*]}"; say "$x"', "first::last\nfirstlast\nfirst💡💡last\nfirst  last\n"],
  ["slices count occupied elements", 'a=([2047]=last [10]="" [0]=first); IFS=:; x="${a[*]:1:2}"; say "$x"; x="${a[*]:10:1}"; say "<$x>"; x="${a[*]:2048}"; say "<$x>"', ":last\n<>\n<>\n"],
  ["element operators", 'a=([2047]=pre_last [10]="" [0]=pre_first); x="${a[*]#pre_}"; say "$x"; x="${a[*]^^}"; say "$x"', "first  last\nPRE_FIRST  PRE_LAST\n"],
  ["empty arrays", 'a=(); x="${a[*]}"; say "<$x>"', "<>\n"],
] as const) {
  test(`small indexed array joins preserve ${name}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  });
}
