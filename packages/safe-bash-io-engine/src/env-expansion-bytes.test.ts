import assert from "node:assert/strict";
import { test } from "node:test";
import { createCommandArguments } from "safe-bash-contracts/command";
import { getEnvironmentValue, setEnvironmentValue, shellValueBytes, shellValueFromBytes } from "safe-bash-contracts/value";
import { scheduleTurn } from "safe-bash-contracts/yield";
import { parseEnvOptions } from "./commands/env-split.js";

const encoder = new TextEncoder();
for (const raw of [false, true]) {
  for (const bytes of [Uint8Array.of(0xff), Uint8Array.of(0x80), encoder.encode("café"), new Uint8Array(), encoder.encode('${OTHER} a "b" \\_ #')]) {
    test(`env expands owned values without reparsing (${raw ? "byte" : "text"} source, ${Buffer.from(bytes).toString("hex")})`, async () => {
      const environment = { OTHER: "expanded", TEXT: "�" };
      const value = shellValueFromBytes(bytes);
      setEnvironmentValue(environment, "RAW", value);
      const source = 'child ${RAW} "${RAW}" pré${RAW}post ${MISSING} "${MISSING}" \'${RAW}\' ${TEXT}';
      const incoming = createCommandArguments(["-S"]).withValues(["-S", raw ? encoder.encode(source) : source]);
      const parsed = await parseEnvOptions(incoming.args, environment, new AbortController().signal, incoming);
      const expected = [encoder.encode("child"), bytes, bytes, Uint8Array.from([...encoder.encode("pré"), ...bytes, ...encoder.encode("post")]), new Uint8Array(), encoder.encode("${RAW}"), encoder.encode("�")];
      assert.equal(parsed.operands.length, expected.length);
      for (const [index, argument] of expected.entries()) assert.deepEqual(parsed.operandValues!.bytes(index), argument);
      parsed.operandValues!.bytes(1)!.fill(0);
      assert.equal(getEnvironmentValue(environment, "RAW"), value);
      assert.deepEqual(shellValueBytes(value), bytes);
    });
  }

  test(`env accounts and traces original expansion bytes (${raw ? "byte" : "text"} source)`, async () => {
    const environment = {};
    setEnvironmentValue(environment, "X", shellValueFromBytes(Uint8Array.of(0xff, 0x80)));
    const incoming = createCommandArguments(["-v", "-S"]).withValues(["-v", "-S", raw ? encoder.encode("${X}") : "${X}"]);
    let trace = "";
    const parsed = await parseEnvOptions(incoming.args, environment, new AbortController().signal, incoming,
      { bytes: 6, arguments: 1, expansions: 1 }, async message => { trace += message; });
    assert.deepEqual(parsed.operandValues!.bytes(0), Uint8Array.of(0xff, 0x80));
    assert.equal(trace, "expanding ${X} into '\\377\\200'\nsplit -S:  '${X}'\n into:    '\\377\\200'\n");
    await assert.rejects(parseEnvOptions(incoming.args, environment, new AbortController().signal, incoming,
      { bytes: 5 }), /split-string byte limit exceeded/);
  });

  test(`env rejects NUL and yields while admitting owned expansion bytes (${raw ? "byte" : "text"} source)`, async () => {
    const environment = {};
    const incoming = createCommandArguments(["-S"]).withValues(["-S", raw ? encoder.encode("${X}") : "${X}"]);
    setEnvironmentValue(environment, "X", shellValueFromBytes(Uint8Array.of(0xff, 0)));
    await assert.rejects(parseEnvOptions(incoming.args, environment, new AbortController().signal, incoming), /NUL is not supported/);
    setEnvironmentValue(environment, "X", shellValueFromBytes(new Uint8Array(8192).fill(0xff)));
    const controller = new AbortController();
    const reason = { cancelled: "byte expansion admission" };
    let checks = 0;
    await assert.rejects(parseEnvOptions(incoming.args, environment, controller.signal, incoming, {}, undefined, () => {
      if (++checks === 3) scheduleTurn(() => controller.abort(reason));
    }), error => error === reason);
  });
}
