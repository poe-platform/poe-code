import type { OpField, OpObject, OpSection } from "./types.js";

export interface OpItemTemplate {
  title: string;
  category: string;
  fields: OpField[];
  sections?: OpSection[];
  [key: string]: unknown;
}

// Empty CLI schemas recorded in https://github.com/zcutlip/pyonepassword/tree/
// 5a243867cdd99e2a88c8d5627ee42b9fc182a90c/pyonepassword/data.
const builtins: Record<string, OpItemTemplate> = {
  Login: {
    title: "", category: "LOGIN",
    fields: [
      { id: "username", type: "STRING", purpose: "USERNAME", label: "username", value: "" },
      { id: "password", type: "CONCEALED", purpose: "PASSWORD", label: "password", password_details: { strength: "TERRIBLE" }, value: "" },
      { id: "notesPlain", type: "STRING", purpose: "NOTES", label: "notesPlain", value: "" }
    ]
  },
  Password: {
    title: "", category: "PASSWORD",
    fields: [
      { id: "password", type: "CONCEALED", purpose: "PASSWORD", label: "password", password_details: { strength: "TERRIBLE" }, value: "" },
      { id: "notesPlain", type: "STRING", purpose: "NOTES", label: "notesPlain", value: "" }
    ]
  },
  Server: {
    title: "", category: "SERVER",
    sections: [{ id: "admin_console", label: "Admin Console" }, { id: "hosting_provider_details", label: "Hosting Provider" }],
    fields: [
      { id: "notesPlain", type: "STRING", purpose: "NOTES", label: "notesPlain", value: "" },
      { id: "url", type: "STRING", label: "URL", value: "" },
      { id: "username", type: "STRING", label: "username", value: "" },
      { id: "password", type: "CONCEALED", label: "password", value: "" },
      { id: "admin_console_url", section: { id: "admin_console", label: "Admin Console" }, type: "STRING", label: "admin console URL", value: "" },
      { id: "admin_console_username", section: { id: "admin_console", label: "Admin Console" }, type: "STRING", label: "admin console username", value: "" },
      { id: "admin_console_password", section: { id: "admin_console", label: "Admin Console" }, type: "CONCEALED", label: "console password", value: "" },
      { id: "name", section: { id: "hosting_provider_details", label: "Hosting Provider" }, type: "STRING", label: "name", value: "" },
      { id: "website", section: { id: "hosting_provider_details", label: "Hosting Provider" }, type: "STRING", label: "website", value: "" },
      { id: "support_contact_url", section: { id: "hosting_provider_details", label: "Hosting Provider" }, type: "STRING", label: "support URL", value: "" },
      { id: "support_contact_phone", section: { id: "hosting_provider_details", label: "Hosting Provider" }, type: "STRING", label: "support phone", value: "" }
    ]
  },
  "SSH Key": {
    title: "", category: "SSH_KEY",
    fields: [
      { id: "notesPlain", type: "STRING", purpose: "NOTES", label: "notesPlain", value: "" },
      { id: "private_key", type: "SSHKEY", label: "private key", value: "" }
    ]
  },
  "Credit Card": {
    title: "", category: "CREDIT_CARD",
    sections: [{ id: "details", label: "Additional Details" }, { id: "contactInfo", label: "Contact Information" }],
    fields: [
      { id: "notesPlain", type: "STRING", purpose: "NOTES", label: "notesPlain", value: "" },
      { id: "cardholder", type: "STRING", label: "cardholder name", value: "" },
      { id: "type", type: "CREDIT_CARD_TYPE", label: "type", value: "" },
      { id: "ccnum", type: "CREDIT_CARD_NUMBER", label: "number", value: "" },
      { id: "cvv", type: "CONCEALED", label: "verification number", value: "" },
      { id: "expiry", type: "MONTH_YEAR", label: "expiry date", value: "" },
      { id: "validFrom", type: "MONTH_YEAR", label: "valid from", value: "" },
      { id: "bank", section: { id: "contactInfo", label: "Contact Information" }, type: "STRING", label: "issuing bank", value: "" },
      { id: "phoneLocal", section: { id: "contactInfo", label: "Contact Information" }, type: "PHONE", label: "phone (local)", value: "" },
      { id: "phoneTollFree", section: { id: "contactInfo", label: "Contact Information" }, type: "PHONE", label: "phone (toll free)", value: "" },
      { id: "phoneIntl", section: { id: "contactInfo", label: "Contact Information" }, type: "PHONE", label: "phone (intl)", value: "" },
      { id: "website", section: { id: "contactInfo", label: "Contact Information" }, type: "URL", label: "website", value: "" },
      { id: "pin", section: { id: "details", label: "Additional Details" }, type: "CONCEALED", label: "PIN", value: "" },
      { id: "creditLimit", section: { id: "details", label: "Additional Details" }, type: "STRING", label: "credit limit", value: "" },
      { id: "cashLimit", section: { id: "details", label: "Additional Details" }, type: "STRING", label: "cash withdrawal limit", value: "" },
      { id: "interest", section: { id: "details", label: "Additional Details" }, type: "STRING", label: "interest rate", value: "" },
      { id: "issuenumber", section: { id: "details", label: "Additional Details" }, type: "STRING", label: "issue number", value: "" }
    ]
  }
};

function normalize(value: string): string {
  return value.toUpperCase().split(" ").join("_");
}

export function getItemTemplate(category: string, templates: readonly OpObject[] = [], fallback?: OpObject): OpItemTemplate {
  const selector = normalize(category);
  const matches = templates.filter(template => [template.id, template.name, template.category].some(value => typeof value === "string" && normalize(value) === selector));
  if (matches.length > 1) throw new Error("Ambiguous item template");
  let selected = matches[0];
  if (!selected) {
    const builtin = Object.values(builtins).find(template => template.category === selector);
    if (builtin) return structuredClone(builtin);
    if (typeof fallback?.category === "string" && normalize(fallback.category) === selector) selected = fallback;
    else throw new Error("Item template schema is unavailable");
  }
  if (typeof selected.category !== "string" || !selected.category || typeof selected.title !== "string" || !Array.isArray(selected.fields) || selected.fields.some(field => field === null || typeof field !== "object" || typeof field.id !== "string" || typeof field.type !== "string")) throw new Error("Invalid item template schema");
  const result: Record<string, unknown> = structuredClone(selected);
  delete result.id;
  delete result.name;
  return result as OpItemTemplate;
}

export function listItemTemplates(templates: readonly OpObject[] = []): string[] {
  const names = new Map(Object.entries(builtins).map(([name, template]) => [template.category, name]));
  for (const template of templates) {
    const schema = getItemTemplate(template.id, templates);
    names.set(normalize(schema.category), template.name ?? schema.category);
  }
  return [...names.values()];
}
