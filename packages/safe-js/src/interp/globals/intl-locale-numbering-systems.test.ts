import {expect, it} from "vitest";
import {run} from "../../run.js";
import {dump} from "../../dump.js";

it.each([
  ["ar", ["latn", "arab"]],
  ["hi", ["latn", "deva"]],
  ["ar-SA", ["arab"]],
  ["ar-EG", ["arab"]],
  ["ar-Arab-EG", ["latn", "arab"]],
  ["ar-u-rg-egzzzz", ["latn", "arab"]],
  ["en", ["latn"]],
  ["zh", ["latn", "hanidec"]],
  ["zh-Hant-TW", ["latn", "hanidec"]],
  ["ta", ["latn", "tamldec"]],
  ["und-BD", ["latn"]],
  ["und-SA", ["latn"]],
  ["abcdefgh", ["latn"]]
])("lists the supported numbering systems for %s with the default first", async (locale, expected) => {
  expect(await run(`return new Intl.Locale(${JSON.stringify(locale)}).getNumberingSystems();`))
    .toMatchObject({ok: true, returnValue: expected});
});

it("honors explicit numbering-system keywords without changing stored locale data", async () => {
  expect(await run(`const locale = new Intl.Locale("ar");
    const first = locale.getNumberingSystems(); first[0] = "changed";
    return [locale.getNumberingSystems(), new Intl.Locale("hi-u-nu-arab").getNumberingSystems(),
      new Intl.Locale("en-u-nu-foobar").getNumberingSystems()];`))
    .toMatchObject({ok: true, returnValue: [["latn", "arab"], ["arab"], ["foobar"]]});
});

it("preserves locale numbering choices and fresh result arrays through a checkpoint", async () => {
  const source = `const locale = new Intl.Locale("hi"); const read = locale.getNumberingSystems;
    const first = read.call(locale); await wait(); const second = read.call(locale);
    return [first, second, first !== second];`;
  let finish: (() => void) | undefined;
  const original = run(source, {bindings: {wait: () => new Promise<void>(resolve => {finish = resolve;})}});
  let checkpoint;
  try {checkpoint = JSON.parse(await dump(original));}
  finally {finish?.();}
  const live = await original;
  const resumed = await run(source, {snapshot: checkpoint, bindings: {wait: () => Promise.resolve()}});
  expect(resumed.returnValue).toEqual(live.returnValue);
  expect(live).toMatchObject({ok: true, returnValue: [["latn", "deva"], ["latn", "deva"], true]});
});
