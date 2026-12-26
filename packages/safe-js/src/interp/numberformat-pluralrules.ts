import { PluralRules } from "../intl-data/dist/pluralrules-engine.js";
import { pluralData } from "../intl-data/dist/pluralrules.js";
import { localeData } from "../intl-data/dist/numberformat.js";

const NativePluralRules = Intl.PluralRules;

class NumberFormatPluralRules extends PluralRules {
  constructor(locales?: string | string[], options?: ConstructorParameters<typeof PluralRules>[1]) {
    const locale = new NativePluralRules(locales).resolvedOptions().locale;
    let selected = locale;
    while (!Object.hasOwn(pluralData, selected) && selected.includes("-")) selected = selected.slice(0, selected.lastIndexOf("-"));
    if (!Object.hasOwn(pluralData, selected)) throw new RangeError(`Missing plural data for ${locale}.`);
    if (!PluralRules.availableLocales.has(selected)) PluralRules.__addLocaleData(pluralData[selected]!());
    if (options?.notation === "compact" && !Object.hasOwn(PluralRules.localeData[selected]!, "numbers")) {
      let dataLocale = selected;
      while (!Object.hasOwn(localeData, dataLocale) && dataLocale.includes("-")) dataLocale = dataLocale.slice(0, dataLocale.lastIndexOf("-"));
      if (!Object.hasOwn(localeData, dataLocale)) throw new RangeError(`Missing compact plural data for ${locale}.`);
      Object.assign(PluralRules.localeData[selected]!, {numbers: localeData[dataLocale]!().data.numbers});
    }
    super(locale, options);
  }
}

export const numberFormatIntl = Object.freeze(Object.create(globalThis.Intl, {
  PluralRules: { value: NumberFormatPluralRules }
})) as Omit<typeof Intl, "PluralRules"> & { PluralRules: typeof NumberFormatPluralRules };
