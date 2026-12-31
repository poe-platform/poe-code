import {expect, it} from "vitest";
// @ts-expect-error Package build script is JavaScript.
import {extractDateTimeFormatData, isolateCalendarData} from "../../scripts/datetimeformat-data.mjs";
// @ts-expect-error Package build script is JavaScript.
import {localeDataModule} from "../../scripts/numberformat-data.mjs";

it("reads the published JSON registration without executing locale scripts", () => {
  const data={locale:"ar",data:{month:["يناير"],pattern:"'{quoted}'"}};
  const script=`(function(data){throw new Error('must not execute')})(JSON.parse(${JSON.stringify(JSON.stringify(data))}));`;
  expect(extractDateTimeFormatData(script,"ar.js")).toEqual(data);
});

it.each(["JSON.parse('{}')", "makeData()", "JSON.parse('{}'), 1"])("rejects incomplete locale payload %s", expression => {
  expect(()=>extractDateTimeFormatData(`(function(data){} )(${expression});`,"en.js")).toThrow();
});

it("interns calendar data without replacing its locale or sharing mutable records", async () => {
  const base={locale:"en",data:{pattern:"year month day"}};
  const chinese={locale:"en",calendar:"chinese",data:{pattern:"year month day"}};
  function* records(){yield ["en",base];yield ["chinese/en",chinese];}
  const source=localeDataModule(records());
  const generated=await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
  const original=generated.localeData.en(),calendar=generated.localeData['chinese/en']();
  expect(original).toEqual(base);expect(calendar).toEqual(chinese);
  original.data.pattern="changed";
  expect(calendar.data.pattern).toBe("year month day");
  expect(generated.localeData.en()).toEqual(base);
});

it("copies calendar arithmetic without its host-global registration", async () => {
  const source=isolateCalendarData(`const data={calendar:'chinese'};
    function registerCalendarData(){throw new Error('host registration executed')}
    registerCalendarData(data);export default data;`);
  const generated=await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
  expect(generated.default).toEqual({calendar:"chinese"});
  expect(()=>isolateCalendarData('registerCalendarData(other);')).toThrow();
});
