import {Temporal} from "../intl-data/dist/temporal-engine.js";
import {DateTimeFormat} from "../intl-data/dist/datetimeformat-engine.js";
import {base, calendars} from "../intl-data/dist/datetimeformat.js";
import type {DateTimeFormatOptions} from "./intl-datetimeformat.js";
import {dateTimeFormatLocales} from "./intl-locale.js";

const NativeDateTimeFormat=Intl.DateTimeFormat;
const loadedCalendars=new Set<string>();
DateTimeFormat.__addTemporalNamespace(Temporal);

export function outsideDateRange(fields: {isoYear:number;isoMonth:number;isoDay:number;hour?:number;minute?:number;second?:number;millisecond?:number}): boolean {
  // Plain dates and year/month records are formatted at noon, including the
  // valid Temporal days beyond Date's endpoints. This tests only range, so
  // Date.UTC's treatment of years 0..99 cannot affect the result.
  return !Number.isFinite(Date.UTC(fields.isoYear,fields.isoMonth-1,fields.isoDay,
    fields.hour??12,fields.minute??0,fields.second??0,fields.millisecond??0));
}

export function createCalendarDateTimeFormat(locales:string|string[],options:DateTimeFormatOptions): InstanceType<typeof DateTimeFormat> {
  options={...options};
  if(typeof options.calendar==="string" && ["islamic","islamic-rgsa"].includes(options.calendar.toLowerCase()))delete options.calendar;
  locales=dateTimeFormatLocales(locales,options);
  const resolved=new NativeDateTimeFormat(locales,options as Intl.DateTimeFormatOptions).resolvedOptions();
  const locale=new Intl.Locale(resolved.locale);
  let selected=locale.baseName;
  if(!Object.hasOwn(base,selected)) {
    selected=locale.minimize().baseName;
    if(!Object.hasOwn(base,selected))selected=locale.maximize().baseName;
  }
  while(!Object.hasOwn(base,selected) && selected.includes("-"))selected=selected.slice(0,selected.lastIndexOf("-"));
  if(!Object.hasOwn(base,selected))throw new RangeError(`Missing DateTimeFormat locale data for ${resolved.locale}.`);
  const calendar=calendars[resolved.calendar];
  if(calendar!==undefined && !loadedCalendars.has(`${resolved.calendar}:${selected}`)) {
    if(!Object.hasOwn(DateTimeFormat.calendarData,resolved.calendar))DateTimeFormat.__addCalendarData(calendar.engine);
    const data=calendar.locales[selected];
    if(data===undefined)throw new RangeError(`Missing ${resolved.calendar} locale data for ${selected}.`);
    DateTimeFormat.__addCalendarLocaleData(data());
    loadedCalendars.add(`${resolved.calendar}:${selected}`);
  }
  if(!DateTimeFormat.availableLocales.has(selected))DateTimeFormat.__addLocaleData(base[selected]!());
  // The numeric formatter is the host's Intl.NumberFormat; permit every
  // numbering system it selected, even if absent from the CLDR locale default.
  const numbering=DateTimeFormat.localeData[selected]!.nu;
  if(!numbering.includes(resolved.numberingSystem))numbering.push(resolved.numberingSystem);
  if(resolved.hourCycle!==undefined) {delete options.hour12;options.hourCycle=resolved.hourCycle;}
  return new DateTimeFormat(new Intl.Locale(selected,{hourCycle:locale.hourCycle}).toString(),
    {...options,timeZone:resolved.timeZone,calendar:resolved.calendar,numberingSystem:resolved.numberingSystem} as Intl.DateTimeFormatOptions);
}

export function needsCalendarFormat(calendar:string,fields:{isoYear:number;isoMonth:number;isoDay:number}):boolean {
  if(calendar==="chinese" || calendar==="dangi")return true;
  if(!["coptic","islamic-civil","islamic-tbla","islamic-umalqura","japanese"].includes(calendar))return false;
  if(outsideDateRange(fields))return true;
  const date=new Date(0);
  date.setUTCFullYear(fields.isoYear,fields.isoMonth-1,fields.isoDay);
  const value=calendars[calendar]!.engine.dateFromTime(date.getTime());
  return calendar==="coptic" ? value.year<=0 : calendar==="japanese" ? value.era==="AD" || value.era==="BC" : value.era==="1";
}

export function needsCalendarFormatAtTime(options:DateTimeFormatOptions,milliseconds:number):boolean {
  const calendar=options.calendar as string;
  if(!Number.isFinite(milliseconds))return false;
  if(calendar==="chinese" || calendar==="dangi")return true;
  if(!["coptic","islamic-civil","islamic-tbla","islamic-umalqura","japanese"].includes(calendar))return false;
  const date=Temporal.Instant.fromEpochMilliseconds(Math.trunc(milliseconds)).toZonedDateTimeISO(options.timeZone as string);
  return needsCalendarFormat(calendar,{isoYear:date.year,isoMonth:date.month,isoDay:date.day});
}
