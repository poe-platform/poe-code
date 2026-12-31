import {calendars} from "../intl-data/dist/datetimeformat.js";

// The pinned Temporal backend consumes year records with month starts (V)
// and month labels (oe). Equal adjacent labels identify an inserted month.
// Decode those records from the same ICU4X tables used by Intl formatting.
export function tableCalendarData(calendar:string,isoDateToEpochDays:(date:{year:number;month:number;day:number})=>number) {
  const {engine,table}=calendars[calendar]!;
  if(table===undefined)throw new TypeError(`Missing ${calendar} calendar table.`);
  const years=new Map<number,{V:number[];oe:string[]}>();
  const alphabet="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const pattern=(index:number)=>table.dictionary[alphabet.indexOf(table.years[index*2])*64+alphabet.indexOf(table.years[index*2+1])];
  return {
    I(year:number) {
      const cached=years.get(year);
      if(cached!==undefined)return cached;
      const index=year-table.firstYear;
      if(!Number.isInteger(index) || index<0 || index>=table.years.length/2)throw new RangeError("Date outside calendar data range.");
      const checkpoint=Math.floor(index/64);
      let day=table.checkpoints[checkpoint];
      for(let prior=checkpoint*64;prior<index;prior++) {
        const packed=pattern(prior);
        const count=packed>>>13?13:12;
        for(let month=0;month<count;month++)day+=29+(packed>>>month&1);
      }
      const packed=pattern(index),leap=packed>>>13;
      const result:{V:number[];oe:string[]}={V:[],oe:[]};
      for(let month=0;month<(leap?13:12);month++) {
        result.V.push(day*86400000);
        result.oe.push(String(month+1-(leap && month>=leap?1:0)));
        day+=29+(packed>>>month&1);
      }
      years.set(year,result);
      return result;
    },
    je(date:{year:number;month:number;day:number}) {
      const fields=engine.dateFromTime(isoDateToEpochDays(date)*86400000);
      return {year:fields.year,month:fields.month+1,day:fields.day};
    }
  };
}
