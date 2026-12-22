/**
 * Invented pages, shaped like the live ones (checked 2026-12-22): a Next.js page whose data travels as
 * `self.__next_f.push([1,"..."])` strings, which concatenated form rows (`<hexid>:<json>` ended by a newline, or
 * `<hexid>:T<hexlen>,<text>` with no newline, where the length counts UTF-8 bytes). Every company, person, id and text
 * here is made up.
 */

export const LISTING_A = "1010000000001";
export const LISTING_B = "1010000000002";
export const LISTING_C = "1010000000003";
export const LISTING_D = "1010000000004";

/** The description of the selected listing, as the site writes it: raw newlines, empty paragraphs, entities, accents, a euro sign and a dash. */
export const DESCRIPTION_HTML =
  "<div>Cocinero/a de partida en Ciudad Imaginaria\n<p></p>Jornada completa &mdash; incorporaci&oacute;n inmediata\n<p></p>" +
  '<h1 class="jobSectionHeader"><b>QUÉ HARÁS\n</b></h1><ul><li>Preparar platos de temporada &amp; postres</li><li>Mantener la cocina limpia<br>y ordenada</li></ul>' +
  "<p>Salario: 1.800 € brutos al mes. Escribe a rrhh@ejemplo.invalid o llama al 612 34 56 78.</p></div>";

export interface FakeListing {
  id: string;
  title?: string;
  company?: string | null;
  employerName?: string;
  location?: string;
  ageInDays?: number;
  easyApply?: boolean;
  sponsored?: boolean;
  rating?: number;
  payPeriod?: string | null;
  pay?: { p10: number; p50: number; p90: number } | null;
  salarySource?: string | null;
  fragments?: string[];
  seoJobLink?: string;
}

/** One entry of `jobListings`, with the members the live ones hold. */
export function jobview(listing: FakeListing): object {
  const employer: Record<string, unknown> = { id: 9000 + Number(listing.id.slice(-1)), name: listing.employerName ?? "Ejemplo Hostelería S.L.", shortName: "Ejemplo" };
  if (listing.rating !== undefined) employer.ratings = { overallRating: listing.rating };
  const header: Record<string, unknown> = {
    adOrderId: 1,
    ageInDays: listing.ageInDays ?? 4,
    easyApply: listing.easyApply ?? false,
    employer,
    expired: false,
    goc: "cocinero/a",
    indeedJobAttribute: { extractedJobAttributes: [{ key: "AAAAA", value: "Contrato indefinido" }], skills: [] },
    isSponsoredEmployer: false,
    isSponsoredJob: listing.sponsored ?? false,
    jobLink: `/partner/jobListing.htm?pos=101&ao=1&s=58&guid=0000000000000000&jobListingId=${listing.id}&jrtk=fake-tracking`,
    jobTitleText: listing.title ?? "Cocinero/a",
    locId: 1,
    locationName: listing.location ?? "Ciudad Imaginaria",
    locationType: "C",
    payCurrency: "EUR",
    payPeriod: listing.payPeriod ?? null,
    payPeriodAdjustedPay: listing.pay ?? null,
    salarySource: listing.salarySource ?? null,
    seoJobLink: listing.seoJobLink ?? `https://www.glassdoor.es/job-listing/cocinero-a-ejemplo-JV_IC1_KO0,10_KE11,18.htm?jl=${listing.id}`,
  };
  if (listing.company !== null) header.employerNameFromSearch = listing.company ?? "Ejemplo Hostelería";
  return {
    jobview: {
      header,
      job: { descriptionFragmentsText: listing.fragments ?? [], jobTitleText: listing.title ?? "Cocinero/a", listingId: Number(listing.id) },
      overview: { shortName: "Ejemplo", squareLogoUrl: "https://media.example.invalid/logo.png" },
    },
  };
}

/** The three listings of the search fixture: a salaried easy-apply one, a bare one without company name, and a sponsored one with a foreign address. */
export const SEARCH_LISTINGS: FakeListing[] = [
  {
    id: LISTING_A,
    title: "Cocinero/a de partida",
    company: "Ejemplo Hostelería",
    location: "Valdivia",
    ageInDays: 2,
    easyApply: true,
    rating: 3.8,
    payPeriod: "ANNUAL",
    pay: { p10: 21000, p50: 21600, p90: 22000 },
    salarySource: "EMPLOYER_PROVIDED",
    fragments: ["Buscamos cocinero/a para equipo joven…", "Incorporación inmediata, jornada completa. Llama al 612 34 56 78."],
  },
  { id: LISTING_B, title: "Ayudante de cocina", company: null, employerName: "Bar Sin Nombre S.A.", location: "Ciudad Imaginaria" },
  { id: LISTING_C, title: "Camarero/a", company: "Terraza Falsa", sponsored: true, seoJobLink: "https://evil.example.invalid/job-listing/x.htm?jl=1010000000003" },
];

export interface FakeSelected {
  id: string;
  title?: string;
  /** `null` leaves the description out of the object. */
  descriptionRef?: string | null;
  expired?: boolean;
  noRating?: boolean;
  payPeriod?: string | null;
  pay?: { p10: number; p50: number; p90: number } | null;
}

/** The selected job: the object that holds `jobDescription` as a reference to a text chunk. */
export function selectedJob(job: FakeSelected): object {
  const details: Record<string, unknown> = {
    adOrderId: 1,
    ageInDays: 3,
    easyApply: true,
    employer: { id: 9001, name: "Ejemplo Hostelería S.L.", ratings: { overallRating: 3.8 } },
    employerNameFromSearch: "Ejemplo Hostelería",
    expired: job.expired ?? false,
    indeedJobAttribute: { education: ["FP"], educationLabel: ["Formación Profesional"], skills: ["cocina"], skillsLabel: ["Cocina", "Higiene alimentaria"] },
    jobLink: `/partner/jobListing.htm?pos=101&ao=1&s=58&jobListingId=${job.id}&jrtk=fake-tracking`,
    jobTitleText: job.title ?? "Cocinero/a de partida",
    locationName: "Valdivia",
    payCurrency: "EUR",
    payPeriod: job.payPeriod ?? null,
    payPeriodAdjustedPay: job.pay ?? null,
    salarySource: null,
    seoJobLink: `https://www.glassdoor.es/job-listing/cocinero-a-de-partida-ejemplo-JV_IC1_KO0,20_KE21,28.htm?jl=${job.id}`,
  };
  const selected: Record<string, unknown> = {
    adOrderId: 1,
    employerId: 9001,
    employerName: "Ejemplo Hostelería S.L.",
    employerRating: 3.8,
    expired: job.expired ?? false,
    isEasyApply: true,
    jobLink: `/partner/jobListing.htm?pos=101&ao=1&s=58&jobListingId=${job.id}&jrtk=fake-tracking`,
    jobListingDetails: details,
    jobTitle: job.title ?? "Cocinero/a de partida",
    listingId: Number(job.id),
    locationName: "Valdivia",
    payCurrency: "EUR",
    payPeriod: job.payPeriod ?? null,
    payPeriodAdjustedPay: job.pay ?? null,
    salarySource: job.pay ? "EMPLOYER_PROVIDED" : null,
    seoJobLink: details.seoJobLink,
  };
  if (job.noRating) {
    delete selected.employerRating;
    details.employer = { id: 9001, name: "Ejemplo Hostelería S.L." };
  } else {
    selected.companyRatings = { overallRating: 3.8, cultureAndValuesRating: 4 };
  }
  if (job.descriptionRef !== null) selected.jobDescription = `$${job.descriptionRef ?? "77"}`;
  return selected;
}

const byteLength = (text: string): number => Buffer.byteLength(text, "utf8");

/** A JSON row of the flight: the id, a colon, the JSON and a newline. */
export const jsonRow = (id: string, value: unknown): string => `${id}:${JSON.stringify(value)}\n`;

/** A text chunk row: the length is in UTF-8 bytes and nothing follows the text, as on the live pages. */
export const textChunk = (id: string, text: string): string => `${id}:T${byteLength(text).toString(16)},${text}`;

/** The concatenated flight of a page: a few unrelated rows, the data and the text chunk. */
export interface FlightOptions {
  count?: number | undefined;
  listings?: FakeListing[];
  selected?: FakeSelected | null;
  description?: string;
  /** Rows to put after everything else (for tests that need a particular layout). */
  extra?: string;
}

export function flightOf(options: FlightOptions = {}): string {
  const listings = options.listings ?? SEARCH_LISTINGS;
  const rows = ['1:"$Sreact.fragment"\n', '3:I[63756,[],""]\n'];
  rows.push(textChunk("11", "/* Glassdoor Sans Initial */\n@font-face {\n  font-family: 'Glassdoor Sans Initial';\n}\n"));
  rows.push(
    jsonRow("0", {
      P: null,
      c: ["", "Empleo", "valdivia-cocinero-empleos-SRCH_IL.0,8_IC1_KO9,17.htm"],
      // the live data nests the list in an object of the same name, next to the filters and the total
      f: [[["$", "$L5", null, { jobListings: { companyFilterOptions: [{ id: 1, shortName: "Ejemplo" }], jobListings: listings.map(jobview), totalJobsCount: options.count === undefined ? 13 : options.count, paginationCursors: [] } }]]],
    }),
  );
  if (options.selected !== null) {
    const selected = options.selected ?? { id: LISTING_A };
    rows.push(jsonRow("2a", ["$", "$L2b", null, { jobDetails: { job: selectedJob(selected) } }]));
    if (selected.descriptionRef !== null) rows.push(textChunk(selected.descriptionRef ?? "77", options.description ?? DESCRIPTION_HTML));
  }
  rows.push('9:null\n');
  if (options.extra !== undefined) rows.push(options.extra);
  return rows.join("");
}

/** `<script>` tags that push the flight in small pieces, so a piece ends inside a row and inside a text chunk, and `<` is escaped as the site does. */
export function pushScripts(flight: string, size = 211): string {
  const tags = ["<script>(self.__next_f=self.__next_f||[]).push([0])</script>"];
  for (let start = 0; start < flight.length; start += size) {
    const piece = JSON.stringify(flight.slice(start, start + size)).replace(/</g, "\\u003c");
    tags.push(`<script>self.__next_f.push([1,${piece}])</script>`);
  }
  return tags.join("");
}

export function page(flight: string, title = "13 empleos de cocinero en Valdivia | Glassdoor"): string {
  return `<!DOCTYPE html><html lang="es"><head><meta charSet="utf-8"/><title>${title}</title></head><body><div id="__next"></div>${pushScripts(flight)}</body></html>`;
}

/** A search page: three listings and the selected job (the first one). */
export const searchPage = (options: FlightOptions = {}): string => page(flightOf(options));

/** A page whose selected job is `id`, as `?jl=<id>` makes it. */
export const offerPage = (id: string, options: FlightOptions = {}): string => page(flightOf({ ...options, selected: { id, ...options.selected } }));

/** The autocomplete answer: cities of the same name in two regions, plus a state and a malformed entry that must be skipped. */
export const LOCATIONS_JSON = JSON.stringify([
  { id: 1001, locationId: 1001, locationType: "C", locationName: "Valdivia", longName: "Valdivia (España)", cityName: "Valdivia", stateName: "Ciudad Imaginaria", countryName: "España", country2LetterIso: "ES", label: "Valdivia" },
  { id: 1002, locationId: 1002, locationType: "C", locationName: "Valdivia de Arriba", longName: "Valdivia de Arriba (España)", cityName: "Valdivia de Arriba", stateName: "Región Falsa", countryName: "España", country2LetterIso: "ES", label: "Valdivia de Arriba" },
  { id: 2001, locationId: 2001, locationType: "S", locationName: "Región Falsa", longName: "Región Falsa (España)", stateName: "Región Falsa", countryName: "España", country2LetterIso: "ES", label: "Región Falsa" },
  { locationType: "C", label: "Sin id" },
  "not an object",
]);

/** The visitor check the site answers a `/job-listing/` request with (403). */
export const SECURITY_PAGE =
  '<!doctype html><html lang="en"><head><title>Security | Glassdoor</title><meta name="robots" content="noindex, nofollow"><style>.cferror_details{font-size:13px}</style></head>' +
  '<body><div class="article-container"><p>Verifying you are human.</p><ul class="cferror_details"><li><strong>Ray ID:</strong> 0000000000000000</li></ul></div>' +
  '<script>window.__CF$cv$params={r:"0",t:"x"};var a=document.createElement("script");a.src="/cdn-cgi/challenge-platform/h/g/orchestrate/chl_page/v1?ray=0";</script></body></html>';

/** Cloudflare's own interstitial. */
export const JUST_A_MOMENT_PAGE =
  '<!DOCTYPE html><html lang="en-US"><head><title>Just a moment...</title></head><body><form id="challenge-form" action="/x?__cf_chl_f_tk=0"></form></body></html>';

/** Some other page with no data in it. */
export const BLANK_PAGE = "<!DOCTYPE html><html><head><title>Glassdoor</title></head><body><p>Hola</p></body></html>";
