// Qualitative attribution only. Never use these runs as resource measurements.
import {takeCoverage,stopCoverage} from 'node:v8';
import {readdirSync,writeFileSync,readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {mark as record} from './observe.mjs';
let active=false,finished=false,before=[];
export function mark(phase,details={}){
 if(phase==='engine-ready'){
  if(active||finished)throw Error('Multiple operation starts');
  takeCoverage();before=readdirSync(process.env.NODE_V8_COVERAGE);active=true;
 }
 if(active&&phase.startsWith('executed')){
  takeCoverage();const candidates=readdirSync(process.env.NODE_V8_COVERAGE).filter(x=>!before.includes(x));const entry=pathToFileURL(process.argv[1]).href;const files=candidates.filter(file=>{try{return JSON.parse(readFileSync(process.env.NODE_V8_COVERAGE+'/'+file,'utf8')).result.some(script=>script.url===entry);}catch{return false;}});stopCoverage();active=false;finished=true;
  writeFileSync(process.env.AUDIT_OPERATION_RECEIPT,JSON.stringify({phase,coverageFiles:files,workerProfilesExcluded:candidates.filter(x=>!files.includes(x)),selection:'Main entrypoint script identity, excluding worker profiles with separate counters',excludedFromResourceMeasurements:true})+'\n');
 }
 record(phase,details);
}
