import { z } from "@pontix/core/adapter";

/**
 * Normalised shapes returned to the model.
 *
 * These are ours, not InfoJobs'. Upstream fields are mapped into this shape so
 * that an upstream rename breaks one mapper instead of every consumer.
 */

/** The pay a search row publishes. Absent for most offers: InfoJobs lets employers leave it out. */
export const salary = z.object({
  min: z.number().nullable(),
  /** Null for an open-ended "from" figure. */
  max: z.number().nullable(),
  /** InfoJobs' own word, `YEAR` for an annual figure. */
  period: z.string().nullable(),
  currency: z.string().nullable(),
  /** `GROSS` or `NET`, as InfoJobs writes it. */
  type: z.string().nullable(),
});

/**
 * One offer in a search result.
 *
 * It carries what a candidate weighs when scanning, and not the employer's
 * internal ids, logo or InfoJobs' promotion flags. `offer` has all of it.
 */
export const offerSummary = z.object({
  code: z.string(),
  title: z.string(),
  companyName: z.string().nullable(),
  city: z.string().nullable(),
  salary: salary.nullable(),
  /** `Presencial`, `Híbrido` or `Solo teletrabajo`; null when the employer did not say. */
  teleworking: z.string().nullable(),
  workday: z.string().nullable(),
  contractType: z.string().nullable(),
  /** An ISO-8601 UTC instant, as InfoJobs sends it. */
  publishedAt: z.string().nullable(),
  url: z.string().url(),
  /** Cut to `DESCRIPTION_LIMIT` characters, ending in an ellipsis when it was. `get_offer` has all of it. */
  description: z.string().nullable(),
});

/** One page of a search. The counts describe this call, not the whole market. */
export const offerSearch = z.object({
  /** The page these offers are from, starting at 1. */
  page: z.number().int().nullable(),
  /** How many offers are in `offers`. */
  returned: z.number().int(),
  /** Offers InfoJobs sent on this page that `limit` cut off. They are not on the next page either. */
  omittedByLimit: z.number().int(),
  /** Whether InfoJobs offers a next page. Ask for it with `nextPage`. */
  hasMore: z.boolean(),
  /** Pass it back as `page`, with the same query. Null on the last page. */
  nextPage: z.number().int().nullable(),
  totalPages: z.number().int().nullable(),
  /** Every offer that matches, across all pages. */
  totalResults: z.number().int(),
  offers: z.array(offerSummary),
});

export const language = z.object({
  language: z.string(),
  level: z.string().nullable(),
});

/** One offer in full. */
export const offerDetail = z.object({
  code: z.string(),
  title: z.string(),
  companyName: z.string().nullable(),
  city: z.string().nullable(),
  province: z.string().nullable(),
  /** As InfoJobs displays it, such as "45.000€ - 45.000€ Bruto/año"; null when the employer left it out. */
  salary: z.string().nullable(),
  teleworking: z.string().nullable(),
  workday: z.string().nullable(),
  contractType: z.string().nullable(),
  contractDuration: z.string().nullable(),
  workingHours: z.string().nullable(),
  /** Free text the employer wrote; empty ones are null. */
  minimumRequirements: z.string().nullable(),
  desiredRequirements: z.string().nullable(),
  requiredSkills: z.array(z.string()),
  requiredLanguages: z.array(language),
  /** The minimum experience InfoJobs asks for, such as "Más de 5 años". */
  experience: z.string().nullable(),
  studies: z.string().nullable(),
  vacancies: z.number().int().nullable(),
  publishedAt: z.string().nullable(),
  url: z.string().url(),
  /** The whole description as plain text, with line breaks kept and contact details redacted. */
  description: z.string().nullable(),
});

export type Salary = z.infer<typeof salary>;
export type OfferSummary = z.infer<typeof offerSummary>;
export type OfferSearch = z.infer<typeof offerSearch>;
export type OfferDetail = z.infer<typeof offerDetail>;
