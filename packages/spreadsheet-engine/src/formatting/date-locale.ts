import { SsconvertError } from "../contracts.js";
import { formattingLocale, type FormattingLocaleProfile } from "./locale.js";

interface DateLocale {
  readonly language: string;
  readonly country: string;
  readonly standardDate: string;
  readonly profile: Pick<FormattingLocaleProfile, "months" | "weekdays" | "shortWeekdays"> & { readonly shortMonths?: readonly string[] };
}

/** Explicit spreadsheet date locales, independent of the process locale. */
export const dateLocales: Readonly<Record<string, DateLocale>> = {
  "409": { language: "en", country: "US", standardDate: "mm/dd/yyyy", profile: formattingLocale("C") },
  "809": { language: "en", country: "GB", standardDate: "dd/mm/yyyy", profile: formattingLocale("C") },
  "407": { language: "de", country: "DE", standardDate: "dd.mm.yyyy", profile: formattingLocale("de_DE") },
  "40E": { language: "hu", country: "HU", standardDate: "yyyy.mm.dd.", profile: {
    months: ["január", "február", "március", "április", "május", "június", "július", "augusztus", "szeptember", "október", "november", "december"],
    shortMonths: ["jan.", "febr.", "márc.", "ápr.", "máj.", "jún.", "júl.", "aug.", "szept.", "okt.", "nov.", "dec."],
    weekdays: ["vasárnap", "hétfő", "kedd", "szerda", "csütörtök", "péntek", "szombat"],
    shortWeekdays: ["V", "H", "K", "Sze", "Cs", "P", "Szo"]
  } }
};

export function dateLocale(tag: string): DateLocale {
  const key = tag.toUpperCase();
  const locale = dateLocales[key] ?? (key.length && [...key].every(c => "0123456789ABCDEF".includes(c)) ? dateLocales[Number.parseInt(key, 16).toString(16).toUpperCase()] : undefined)
    ?? Object.values(dateLocales).find(locale => `${locale.language}-${locale.country}`.toUpperCase() === key);
  if (!locale) throw new SsconvertError("unsupported-feature", `Unsupported spreadsheet date locale: ${tag}`);
  return locale;
}
