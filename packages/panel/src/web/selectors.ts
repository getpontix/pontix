/**
 * Where the parts of one account's Connect control live in the row.
 *
 * Module and account both, always: a row can hold several accounts, each with
 * its own button, note and step view, and finding "the first note in the
 * section" quietly writes into the wrong one. The names are the `data-`
 * attributes `views/modules.ts` writes. Ids and account names are checked
 * server-side (`[a-z][a-z0-9-]*`) before they reach a page, so they are safe
 * inside a quoted attribute selector.
 */
export type ConnectPart = "button" | "note" | "steps";

const ATTRIBUTE: Readonly<Record<ConnectPart, string>> = {
  button: "data-connect",
  note: "data-connect-note",
  steps: "data-steps",
};

export function connectSelector(part: ConnectPart, id: string, account: string): string {
  return `[${ATTRIBUTE[part]}="${id}"][data-account="${account}"]`;
}
