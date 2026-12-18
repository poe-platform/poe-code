import { HtmlBudget } from "./contracts.js";
import { asciiLower, htmlSpace } from "./entities.js";

// HTML's quirks-mode public identifier prefixes (html5ever 0.26.0).
const publicPrefixes = [
    "-//advasoft ltd//dtd html 3.0 aswedit + extensions//",
    "-//as//dtd html 3.0 aswedit + extensions//",
    "-//ietf//dtd html 2.0 level 1//",
    "-//ietf//dtd html 2.0 level 2//",
    "-//ietf//dtd html 2.0 strict level 1//",
    "-//ietf//dtd html 2.0 strict level 2//",
    "-//ietf//dtd html 2.0 strict//",
    "-//ietf//dtd html 2.0//",
    "-//ietf//dtd html 2.1e//",
    "-//ietf//dtd html 3.0//",
    "-//ietf//dtd html 3.2 final//",
    "-//ietf//dtd html 3.2//",
    "-//ietf//dtd html 3//",
    "-//ietf//dtd html level 0//",
    "-//ietf//dtd html level 1//",
    "-//ietf//dtd html level 2//",
    "-//ietf//dtd html level 3//",
    "-//ietf//dtd html strict level 0//",
    "-//ietf//dtd html strict level 1//",
    "-//ietf//dtd html strict level 2//",
    "-//ietf//dtd html strict level 3//",
    "-//ietf//dtd html strict//",
    "-//ietf//dtd html//",
    "-//metrius//dtd metrius presentational//",
    "-//microsoft//dtd internet explorer 2.0 html strict//",
    "-//microsoft//dtd internet explorer 2.0 html//",
    "-//microsoft//dtd internet explorer 2.0 tables//",
    "-//microsoft//dtd internet explorer 3.0 html strict//",
    "-//microsoft//dtd internet explorer 3.0 html//",
    "-//microsoft//dtd internet explorer 3.0 tables//",
    "-//netscape comm. corp.//dtd html//",
    "-//netscape comm. corp.//dtd strict html//",
    "-//o'reilly and associates//dtd html 2.0//",
    "-//o'reilly and associates//dtd html extended 1.0//",
    "-//o'reilly and associates//dtd html extended relaxed 1.0//",
    "-//softquad software//dtd hotmetal pro 6.0::19990601::extensions to html 4.0//",
    "-//softquad//dtd hotmetal pro 4.0::19971010::extensions to html 4.0//",
    "-//spyglass//dtd html 2.0 extended//",
    "-//sq//dtd html 2.0 hotmetal + extensions//",
    "-//sun microsystems corp.//dtd hotjava html//",
    "-//sun microsystems corp.//dtd hotjava strict html//",
    "-//w3c//dtd html 3 1995-03-24//",
    "-//w3c//dtd html 3.2 draft//",
    "-//w3c//dtd html 3.2 final//",
    "-//w3c//dtd html 3.2//",
    "-//w3c//dtd html 3.2s draft//",
    "-//w3c//dtd html 4.0 frameset//",
    "-//w3c//dtd html 4.0 transitional//",
    "-//w3c//dtd html experimental 19960712//",
    "-//w3c//dtd html experimental 970421//",
    "-//w3c//dtd w3 html//",
    "-//w3o//dtd w3 html 3.0//",
    "-//webtechs//dtd mozilla html 2.0//",
    "-//webtechs//dtd mozilla html//",
];
const publicMatches = ["-//w3o//dtd w3 html strict 3.0//en//", "-/w3c/dtd html 4.0 transitional/en", "html"];
const html4Prefixes = ["-//w3c//dtd html 4.01 frameset//", "-//w3c//dtd html 4.01 transitional//"];
const systemMatch = "http://www.ibm.com/data/dtd/v11/ibmxhtml1-transitional.dtd";
const comparisonLength = Math.max(systemMatch.length, ...publicPrefixes.map(value => value.length), ...publicMatches.map(value => value.length), ...html4Prefixes.map(value => value.length));

type State = "beforeName" | "name" | "afterName" | "keyword" | "beforePublic" | "public" | "afterPublic" | "beforeSystem" | "system" | "afterSystem" | "bogus" | "done";

/** Classify a doctype after <!doctype without materializing stored identifiers.
 * Only a prefix through the longest comparison plus one character is needed;
 * the rest is still scanned and charged, with no identifier-length limit. */
export class DoctypeMode {
  private state: State = "beforeName";
  private value = "";
  private quote = "";
  private forced = false;
  private html = false;
  private publicQuirks = false;
  private html4 = false;
  private hasSystem = false;
  private systemQuirks = false;
  constructor(private readonly budget: HtmlBudget) {}

  write(chunk: string): void {
    this.budget.charge("work", chunk.length);
    for (const character of chunk) {
      const c = character === "\0" ? "\ufffd" : asciiLower(character);
      if (this.state === "done") continue;
      if (this.state === "bogus") { if (c === ">") this.state = "done"; continue; }
      if (this.state === "beforeName") {
        if (htmlSpace(c)) continue;
        this.state = "name";
      }
      if (this.state === "name") {
        if (c !== ">" && !htmlSpace(c)) { this.add(c); continue; }
        this.html = this.value === "html";
        this.value = "";
        this.state = c === ">" ? "done" : "afterName";
        continue;
      }
      if (this.state === "afterName") {
        if (htmlSpace(c)) continue;
        if (c === ">") { this.state = "done"; continue; }
        this.state = "keyword";
      }
      if (this.state === "keyword") {
        this.add(c);
        if (!"public".startsWith(this.value) && !"system".startsWith(this.value)) {
          this.forced = true;
          this.state = c === ">" ? "done" : "bogus";
        } else if (this.value.length === 6) {
          this.state = this.value === "public" ? "beforePublic" : "beforeSystem";
          this.value = "";
        }
        continue;
      }
      if (this.state === "beforePublic" || this.state === "beforeSystem" || this.state === "afterPublic") {
        if (htmlSpace(c)) continue;
        if (c === '"' || c === "'") {
          this.quote = c;
          this.state = this.state === "beforePublic" ? "public" : "system";
          if (this.state === "system") this.hasSystem = true;
        } else {
          if (c !== ">" || this.state !== "afterPublic") this.forced = true;
          this.state = c === ">" ? "done" : "bogus";
        }
        continue;
      }
      if (this.state === "public" || this.state === "system") {
        if (c === ">") { this.forced = true; this.state = "done"; continue; }
        if (c !== this.quote) { this.add(c); continue; }
        if (this.state === "public") {
          this.budget.charge("work", (publicPrefixes.length + publicMatches.length + html4Prefixes.length) * comparisonLength);
          this.publicQuirks = publicMatches.includes(this.value) || publicPrefixes.some(prefix => this.value.startsWith(prefix));
          this.html4 = html4Prefixes.some(prefix => this.value.startsWith(prefix));
          this.state = "afterPublic";
        } else {
          this.budget.charge("work", systemMatch.length);
          this.systemQuirks = this.value === systemMatch;
          this.state = "afterSystem";
        }
        this.value = "";
        continue;
      }
      if (this.state === "afterSystem") {
        if (htmlSpace(c)) continue;
        // Bogus trailing data after a complete system identifier does not force quirks.
        this.state = c === ">" ? "done" : "bogus";
      }
    }
  }
  private add(c: string): void {
    if (this.value.length > comparisonLength) return;
    this.budget.charge("retainedBytes", c.length * 2);
    this.value += c;
  }
  finish(): boolean {
    return (this.state !== "done" && this.state !== "bogus") || this.forced || !this.html ||
      this.publicQuirks || this.systemQuirks || (this.html4 && !this.hasSystem);
  }
}
