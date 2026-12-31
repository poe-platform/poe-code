import {isFatalSandboxError,resumableBudgetErrors,type Budget} from "../budget.js";
import {readDateTimeFormatOptions,type DateTimeOptionsState} from "../date-locale.js";
import {canonicalizeGuestLocales,type LocaleListState} from "../intl-options.js";
import {prepareDateTimeFormat} from "../intl-locale.js";
import {retainValues} from "../resources.js";
import type {SandboxCallContext,SandboxValue} from "../values.js";

export async function formatTemporalLocale(args: readonly SandboxValue[], budget: Budget, context: SandboxCallContext | undefined,
  format: (locales: string[], options: Record<string,string | number | boolean>) => string, rejectTimeZone = false): Promise<string> {
  const frame=context?.reflectionFrame;
  const state=(frame?.state ?? {phase:"locales"}) as {
    phase:"locales" | "options" | "result"; locales?:LocaleListState; options?:DateTimeOptionsState; result?:string;
  };
  if(frame!==undefined)frame.state=state as unknown as SandboxValue;
  const release=retainValues(budget,()=>[...args,state]);
  try {
    if(state.phase==="locales"){
      await canonicalizeGuestLocales(args[0],budget,context,state.locales ??= {phase:"init",locales:[],length:0,index:0,cursor:0});
      state.phase="options";
    }
    if(state.phase==="options"){
      const options=await readDateTimeFormatOptions(args[1],budget,context,rejectTimeZone,
        state.options ??= {phase:"init",index:0,options:Object.create(null)});
      state.result=format(prepareDateTimeFormat(state.locales!.locales,options),options);
      delete state.locales;delete state.options;
      state.phase="result";
    }
    return budget.allocateString(state.result!);
  } catch(error){
    if(frame?.state===state && state.phase==="result" && isFatalSandboxError(error) && error.budget==="stringLength")
      resumableBudgetErrors.add(error);
    throw error;
  } finally {release();}
}
