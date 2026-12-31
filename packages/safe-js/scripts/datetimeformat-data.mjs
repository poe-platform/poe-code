import {readFile, readdir, mkdir, writeFile, copyFile, stat} from "node:fs/promises";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {dirname, resolve} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import {build} from "esbuild";
import ts from "typescript";
import {localeDataModule} from "./numberformat-data.mjs";

export function extractDateTimeFormatData(source, filename) {
  const parsed=ts.createSourceFile(filename,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
  const statement=parsed.statements[0];
  if(parsed.parseDiagnostics.length || parsed.statements.length!==1 || !ts.isExpressionStatement(statement) ||
      !ts.isCallExpression(statement.expression) || statement.expression.arguments.length!==1)
    throw new TypeError(`Unexpected DateTimeFormat locale script: ${filename}`);
  const argument=statement.expression.arguments[0];
  if(!ts.isCallExpression(argument) || argument.expression.getText(parsed)!=="JSON.parse" ||
      argument.arguments.length!==1 || !ts.isStringLiteral(argument.arguments[0]))
    throw new TypeError(`Unexpected DateTimeFormat locale payload: ${filename}`);
  const value=JSON.parse(argument.arguments[0].text);
  if(value===null || typeof value!=="object" || typeof value.locale!=="string" ||
      value.data===null || typeof value.data!=="object" || Array.isArray(value.data) ||
      Intl.getCanonicalLocales(value.locale)[0]!==value.locale)
    throw new TypeError(`Invalid DateTimeFormat locale data: ${filename}`);
  return value;
}

export function isolateCalendarData(source) {
  const parsed=ts.createSourceFile("calendar.js",source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
  const registration=parsed.statements.filter(statement=>ts.isExpressionStatement(statement) &&
    ts.isCallExpression(statement.expression) && ts.isIdentifier(statement.expression.expression) &&
    statement.expression.expression.text==="registerCalendarData");
  if(parsed.parseDiagnostics.length || registration.length!==1 || registration[0].expression.arguments.length!==1 ||
      registration[0].expression.arguments[0].getText(parsed)!=="data")
    throw new TypeError("Unexpected calendar registration.");
  return source.slice(0,registration[0].getStart(parsed))+source.slice(registration[0].end);
}

function useHostTimeZones(source) {
  const parsed=ts.createSourceFile("datetimeformat.js",source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
  const edits=[];
  for(const statement of parsed.statements) {
    if(!ts.isFunctionDeclaration(statement) || !statement.body)continue;
    if(statement.name?.text==="getApplicableZoneData") edits.push([statement.body.getStart(parsed),statement.body.end,
      "{const offset=UTCOffsetNanoseconds(timeZone);return [offset??hostTimeZoneOffset(t,timeZone),false];}"]);
    if(statement.name?.text==="IsValidTimeZoneName") edits.push([statement.body.getStart(parsed),statement.body.end,
      '{try {new Intl.DateTimeFormat("en",{timeZone:tz});return true;}catch{return false;}}']);
    if(statement.name?.text==="FormatDateTimePattern") {
      const visit=node=>{
        if(ts.isIfStatement(node) && node.expression.getText(parsed)==='p === "timeZoneName"') {
          edits.push([node.thenStatement.getStart(parsed),node.thenStatement.end,
            '{setDataProperty(result, `${result.length}`, {type:p,value:hostTimeZoneName(internalSlots.locale,internalSlots.numberingSystem,internalSlots.timeZone,ownField(format,"timeZoneName")??internalSlots.timeZoneName,numberFrom(floorToMilliseconds(epochNanoseconds)))});}']);
        } else ts.forEachChild(node,visit);
      };
      visit(statement.body);
    }
  }
  if(parsed.parseDiagnostics.length || edits.length!==3)throw new TypeError("Unexpected DateTimeFormat time-zone implementation.");
  for(const [start,end,replacement] of edits.sort((a,b)=>b[0]-a[0]))source=source.slice(0,start)+replacement+source.slice(end);
  return source;
}

function useCalendarTables(source) {
  const parsed=ts.createSourceFile("exoticCalendars-utils.js",source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
  const declarations=parsed.statements.filter(statement=>ts.isFunctionDeclaration(statement) && statement.name?.text==="createIntlScrapedCalendarData");
  if(parsed.parseDiagnostics.length || declarations.length!==1 || !declarations[0].body ||
    declarations[0].parameters.length!==1 || declarations[0].parameters[0].name.getText(parsed)!=="normCalendarId")
    throw new TypeError("Unexpected Temporal calendar implementation.");
  const start=declarations[0].body.getStart(parsed)+1;
  return source.slice(0,start)+'\nif(normCalendarId==="chinese" || normCalendarId==="dangi")return tableCalendarData(normCalendarId,isoDateToEpochDays);\n'+source.slice(start);
}

async function generate() {
  const root=fileURLToPath(new URL("../",import.meta.url));
  const manifest=JSON.parse(await readFile(resolve(root,"package.json"),"utf8"));
  const prefix="@formatjs/intl-datetimeformat-calendar-";
  const calendars=Object.keys(manifest.devDependencies).filter(name=>name.startsWith(prefix)).map(name=>name.slice(prefix.length)).sort();
  const output=resolve(root,"src/intl-data/dist");
  const files=["datetimeformat.js","datetimeformat.d.ts","datetimeformat-engine.js","datetimeformat-engine.d.ts","temporal-engine.js","temporal-engine.d.ts",
    "datetimeformat-locales.js",...calendars.map(calendar=>`datetimeformat-${calendar}.js`)];
  if(process.argv.includes("--copy")) {
    const destination=resolve(root,"dist/intl-data/dist");
    await mkdir(destination,{recursive:true});
    for(const file of files)await copyFile(resolve(output,file),resolve(destination,file));
    return;
  }
  if(!process.argv.includes("--force")) {
    try {
      const inputs=await Promise.all([stat(fileURLToPath(import.meta.url)),stat(resolve(root,"package.json")),stat(fileURLToPath(new URL("numberformat-data.mjs",import.meta.url)))]);
      const outputs=await Promise.all(files.map(file=>stat(resolve(output,file))));
      if(outputs.every(file=>file.size>0 && inputs.every(input=>file.mtimeMs>=input.mtimeMs)))return;
    } catch { /* Generate missing or outdated data. */ }
  }
  const require=createRequire(import.meta.url);
  await mkdir(output,{recursive:true});
  const engineDirectory=dirname(require.resolve("@formatjs/intl-datetimeformat"));
  const license=await readFile(resolve(engineDirectory,"LICENSE.md"),"utf8");
  if(license.includes("*/"))throw new TypeError("Invalid DateTimeFormat license.");
  await build({stdin:{contents:useHostTimeZones(await readFile(require.resolve("@formatjs/intl-datetimeformat"),"utf8")),
    resolveDir:engineDirectory,sourcefile:"datetimeformat.js"},bundle:true,format:"esm",platform:"neutral",
    outfile:resolve(output,"datetimeformat-engine.js"),define:{globalThis:"safeJsIntlGlobal",Intl:"safeJsIntlGlobal.Intl"},
    banner:{js:`/*!\n${license}\n*/\nimport {hostTimeZoneOffset,hostTimeZoneName} from "../../interp/datetimeformat-time-zone.js";\nconst safeJsIntlGlobal = {Intl:Object.create(null,Object.getOwnPropertyDescriptors(Intl))};`},legalComments:"inline"});
  await copyFile(resolve(engineDirectory,"index.d.ts"),resolve(output,"datetimeformat-engine.d.ts"));
  const temporalEntry=require.resolve("temporal-polyfill/full/implementation");
  const temporalLicense=await readFile(resolve(dirname(temporalEntry),"../LICENSE"),"utf8");
  if(temporalLicense.includes("*/"))throw new TypeError("Invalid Temporal license.");
  let calendarModules=0;
  await build({entryPoints:[temporalEntry],bundle:true,format:"esm",platform:"neutral",outfile:resolve(output,"temporal-engine.js"),
    banner:{js:`/*!\n${temporalLicense}\n*/\nimport {tableCalendarData} from "../../interp/temporal-lunisolar.js";`},legalComments:"inline",
    plugins:[{name:"calendar-tables",setup(build){
      build.onLoad({filter:/exoticCalendars-utils\.js$/},async({path})=>{
        calendarModules++;
        return {contents:useCalendarTables(await readFile(path,"utf8")),resolveDir:dirname(path),loader:"js"};
      });
    }}]});
  if(calendarModules!==1)throw new TypeError("Missing Temporal calendar module.");
  await writeFile(resolve(output,"temporal-engine.d.ts"),'export {Temporal,Intl,toTemporalInstant} from "temporal-polyfill/full/implementation";\n');
  const imports=['import {localeData} from "./datetimeformat-locales.js";'];
  const entries=[];
  const tables=[];
  const directories=new Map();
  const licenses=new Set([license]);
  for(const calendar of calendars) {
    const directory=dirname(require.resolve(prefix+calendar));
    directories.set(calendar,directory);
    const ownerLicense=await readFile(resolve(directory,"LICENSE.md"),"utf8");
    licenses.add(ownerLicense);
    if(ownerLicense.includes("*/"))throw new TypeError("Invalid calendar license.");
    let source=isolateCalendarData(await readFile(resolve(directory,"index.js"),"utf8"));
    const lunisolar=calendar==="chinese" || calendar==="dangi";
    if(lunisolar) {
      const parsed=ts.createSourceFile("calendar.js",source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
      const table=parsed.statements.filter(statement=>ts.isVariableStatement(statement))
        .flatMap(statement=>[...statement.declarationList.declarations]).filter(declaration=>declaration.name.getText(parsed)===calendar);
      if(parsed.parseDiagnostics.length || table.length!==1 || !table[0].initializer || !ts.isObjectLiteralExpression(table[0].initializer))
        throw new TypeError(`Missing ${calendar} calendar table.`);
      source+=`\nexport {${calendar} as table};\n`;
    }
    await build({stdin:{contents:source,resolveDir:directory,sourcefile:"calendar.js"},bundle:true,format:"esm",platform:"neutral",
      outfile:resolve(output,`datetimeformat-${calendar}.js`),banner:{js:`/*!\n${ownerLicense}\n*/`},legalComments:"inline"});
    const index=entries.length;
    imports.push(`import engine${index}${lunisolar?`,{table as table${index}}`:""} from "./datetimeformat-${calendar}.js";`);
    entries.push(`${JSON.stringify(calendar)}: engine${index}`);
    if(lunisolar)tables.push(`${JSON.stringify(calendar)}: table${index}`);
  }
  const names=(await readdir(resolve(engineDirectory,"locale-data"))).filter(name=>name.endsWith(".js")).sort();
  if(!names.length)throw new TypeError("Missing DateTimeFormat locale data.");
  const hourCycles={};
  function* values() {
    for(const name of names) {
      const base=extractDateTimeFormatData(readFileSync(resolve(engineDirectory,"locale-data",name),"utf8"),name);
      const {hourCycle12,hourCycle24}=base.data;
      if(!["h11","h12"].includes(hourCycle12) || !["h23","h24"].includes(hourCycle24))
        throw new TypeError(`Missing hour-cycle data for ${base.locale}.`);
      hourCycles[base.locale]={hourCycle12,hourCycle24};
      yield [base.locale,base];
      for(const [calendar,directory] of directories) {
        const value=extractDateTimeFormatData(readFileSync(resolve(directory,"locale-data",name),"utf8"),name);
        if(value.calendar!==calendar || value.locale!==base.locale)throw new TypeError(`Unexpected calendar in ${name}.`);
        yield [`${calendar}/${base.locale}`,value];
      }
    }
  }
  const source=localeDataModule(values(),[...licenses].join("\n\n"));
  await writeFile(resolve(output,"datetimeformat-locales.js"),source);
  console.log(JSON.stringify({dateTimeFormatLocales:names.length,calendars:calendars.length,sourceBytes:Buffer.byteLength(source)}));
  await writeFile(resolve(output,"datetimeformat.js"),imports.join("\n")+`
export const base=Object.fromEntries(Object.entries(localeData).filter(([key])=>!key.includes("/")));
export const hourCycles=${JSON.stringify(hourCycles)};
const tables={${tables.join(",")}};
export const calendars=Object.fromEntries(Object.entries({${entries.join(",")}}).map(([calendar,engine])=>[
  calendar,{engine,table:tables[calendar],locales:Object.fromEntries(Object.keys(base).map(locale=>[locale,localeData[calendar+"/"+locale]]))}
]));
`);
  await writeFile(resolve(output,"datetimeformat.d.ts"),`import {DateTimeFormat} from "./datetimeformat-engine.js";
export declare const base: Readonly<Record<string,()=>Parameters<typeof DateTimeFormat.__addLocaleData>[0]>>;
export declare const hourCycles: Readonly<Record<string,{hourCycle12:"h11"|"h12";hourCycle24:"h23"|"h24"}>>;
export declare const calendars: Readonly<Record<string,{
  engine:Parameters<typeof DateTimeFormat.__addCalendarData>[0];
  table?:{firstYear:number;endDay:number;checkpoints:readonly number[];dictionary:readonly number[];years:string};
  locales:Readonly<Record<string,()=>Parameters<typeof DateTimeFormat.__addCalendarLocaleData>[0]>>;
}>>;
`);
}

if(process.argv[1]!==undefined && pathToFileURL(resolve(process.argv[1])).href===import.meta.url)await generate();
