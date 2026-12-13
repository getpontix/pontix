/**
 * Redaction of contact details in the text advertisers write.
 *
 * Fotocasa's JSON is plain text, so nothing else is needed here: no entity decoding, no tag stripping.
 */

const REDACTED = "[redacted]";
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
/** Nine digits starting 6-9, with spaces, dots or dashes between them, and an optional +34 / 0034 prefix. */
const PHONE = /(?<![\w.,])(?:(?:\+|00)34[\s.-]?)?[6-9](?:[\s.-]?\d){8}(?!\d)/g;

/** Replaces emails and Spanish phone numbers in text an advertiser wrote with `[redacted]`, so contact details never reach the model. */
export function redactContacts(text: string): string {
  return text.replace(EMAIL, REDACTED).replace(PHONE, REDACTED);
}
