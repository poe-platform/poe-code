// Qualitative attribution only. Never use these runs as resource measurements.
import {takeCoverage,stopCoverage} from 'node:v8';
import {readdirSync,writeFileSync} from 'node:fs';
import {mark as record} from './observe.mjs';
let active=false,finished=false,before=[];
export function mark(phase,details={}){
 if(phase==='engine-ready'){
  if(active||finished)throw Error('Multiple operation starts');
  takeCoverage();before=readdirSync(process.env.NODE_V8_COVERAGE);active=true;
 }
 if(active&&phase.startsWith('executed')){
  takeCoverage();const files=readdirSync(process.env.NODE_V8_COVERAGE).filter(x=>!before.includes(x));stopCoverage();active=false;finished=true;
  writeFileSync(process.env.AUDIT_OPERATION_RECEIPT,JSON.stringify({phase,coverageFiles:files,excludedFromResourceMeasurements:true})+'\n');
 }
 record(phase,details);
}
