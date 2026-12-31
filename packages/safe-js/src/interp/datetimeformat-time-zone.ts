import {Temporal} from "temporal-polyfill/full/implementation";

const NativeDateTimeFormat=Intl.DateTimeFormat;

// Calendar formatting uses the same full-range IANA data as the rest of
// SafeJS, including historical offsets and future daylight-saving rules.
export function hostTimeZoneOffset(milliseconds:number,timeZone:string):number {
  return Temporal.Instant.fromEpochMilliseconds(milliseconds).toZonedDateTimeISO(timeZone).offsetNanoseconds;
}

export function hostTimeZoneName(locale:string,numberingSystem:string,timeZone:string,
  timeZoneName:Intl.DateTimeFormatOptions["timeZoneName"],milliseconds:number):string {
  return new NativeDateTimeFormat(locale,{numberingSystem,timeZone,timeZoneName})
    .formatToParts(milliseconds).find(part=>part.type==="timeZoneName")!.value;
}
