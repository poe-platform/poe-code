import { error, numericResult } from "../values.js";
import { numberArg } from "./common.js";
import { gregorian, leapYear, serialDate } from "./dates.js";
import { calendarFunctions } from "./calendars.js";
import type { FunctionImplementation } from "./types.js";

/** OpenFormula extensions used by Calc, admitted through the usual argument budgets. */
export const calcFunctions: Readonly<Record<string, { signature: string; implementation: FunctionImplementation }>> = {
  "ORG.OPENOFFICE.EASTERSUNDAY": { signature: "f", implementation: calendarFunctions.EASTERSUNDAY! },
  ...Object.fromEntries(["DAYSINMONTH", "DAYSINYEAR", "ISLEAPYEAR", "WEEKSINYEAR"].map(name => ["ORG.OPENOFFICE." + name, {
    signature: "f", implementation: ((args, host) => {
      const date = serialDate(numberArg(args, 0, host), host);
      if (!date) return error("#NUM!");
      const year = date.getUTCFullYear();
      if (name === "DAYSINMONTH") return numericResult(gregorian(year, date.getUTCMonth() + 2, 0).getUTCDate());
      if (name === "DAYSINYEAR") return numericResult(leapYear(year) ? 366 : 365);
      if (name === "ISLEAPYEAR") return numericResult(Number(leapYear(year)));
      const first = gregorian(year, 1, 1).getUTCDay();
      return numericResult(first === 4 || first === 3 && leapYear(year) ? 53 : 52);
    }) satisfies FunctionImplementation
  }])),
  ...Object.fromEntries(["MONTHS", "WEEKS", "YEARS"].map(name => ["ORG.OPENOFFICE." + name, {
    signature: "fff", implementation: ((args, host) => {
      let from = serialDate(numberArg(args, 0, host), host), to = serialDate(numberArg(args, 1, host), host);
      const mode = Math.trunc(numberArg(args, 2, host));
      if (!from || !to || ![0, 1].includes(mode)) return error("#VALUE!");
      const sign = from > to ? -1 : 1;
      if (sign < 0) [from, to] = [to, from];
      const years = to.getUTCFullYear() - from.getUTCFullYear();
      if (name === "WEEKS") return numericResult(sign * (mode
        ? Math.floor((to.getTime() / 86400000 + 3) / 7) - Math.floor((from.getTime() / 86400000 + 3) / 7)
        : Math.floor((to.getTime() - from.getTime()) / (7 * 86400000))));
      const months = years * 12 + to.getUTCMonth() - from.getUTCMonth() - (mode ? 0 : Number(to.getUTCDate() < from.getUTCDate()));
      return numericResult(sign * (name === "MONTHS" ? months : mode ? years : Math.floor(months / 12)));
    }) satisfies FunctionImplementation
  }])),
  ISOWEEKNUM: { signature: "f|f", implementation(args, host) {
    const date = serialDate(numberArg(args, 0, host), host), mode = Math.trunc(numberArg(args, 1, host, 2));
    if (!date || ![1, 2].includes(mode)) return error("#VALUE!");
    // The legacy second argument selects Sunday or Monday as the week's start.
    date.setUTCDate(date.getUTCDate() + 3 - (date.getUTCDay() - (mode - 1) + 7) % 7);
    return numericResult(1 + Math.floor((date.getTime() - gregorian(date.getUTCFullYear(), 1, 1).getTime()) / (7 * 86400000)));
  } }
};
