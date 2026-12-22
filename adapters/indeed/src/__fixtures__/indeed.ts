/**
 * Pages shaped like the live es.indeed.com HTML (probed 2026-12-22) but written for the tests: every company,
 * title, place, description and job key below is invented (`example.com` and `example.org` are reserved for this).
 * Key names and nesting follow the real inline JSON. The contact details in the free text are kept in on purpose so
 * the tests can prove they never reach a parser's output.
 */

export const KEY_A = "0123456789abcdef";
export const KEY_B = "fedcba9876543210";
export const KEY_C = "a1b2c3d4e5f60718";

/** Strings that must never appear in any parser output. */
export const FORBIDDEN = ["rrhh@example.org", "+34 612 345 678", "612 345 678", "<li>", "&amp;"];

/** Normal pages carry Cloudflare's detection script too; it must not make a page look like a challenge. */
const CLOUDFLARE_SCRIPT = `<script>(function(){var s=document.createElement('script');s.src='/cdn-cgi/challenge-platform/scripts/jsd/main.js';document.head.appendChild(s);})();</script>`;

export const CARDS = [
  {
    jobkey: KEY_A,
    displayTitle: "Desarrollador/a React {Senior} \"remoto\"",
    title: "Desarrollador/a React",
    company: "Ejemplo Software S.L.",
    companyRating: 4.1,
    formattedLocation: "Valdivia, Ciudad Imaginaria",
    jobLocationCity: "Valdivia",
    jobLocationState: "CI",
    pubDate: 1795500000000,
    createDate: 1795400000000,
    formattedRelativeTime: "Recién publicado",
    jobTypes: ["Jornada completa", "Indefinido"],
    remoteLocation: true,
    salarySnippet: { currency: "EUR", salaryTextFormatted: false, source: "EXTRACTION", text: "De 30.000 € a 40.000 € al año" },
    snippet: "<ul><li>Trabajar con React &amp; TypeScript en el equipo de producto.</li><li>Escribe a rrhh@example.org o llama al +34 612 345 678.</li></ul>",
    link: "/rc/clk?jk=0123456789abcdef&bb=invented&vjs=3",
    viewJobLink: "/viewjob?jk=0123456789abcdef&from=vjs",
    sponsored: false,
    expired: false,
    urgentlyHiring: false,
    taxonomyAttributes: [{ label: "job-types", attributes: [{ label: "Jornada completa", suid: "invented1" }] }],
  },
  {
    jobkey: KEY_B,
    displayTitle: "Técnico de soporte",
    title: "Técnico de soporte",
    company: "Muestra Servicios",
    formattedLocation: "Villa Ejemplo",
    pubDate: 1795000000000,
    formattedRelativeTime: "Hace 3 días",
    jobTypes: [],
    remoteLocation: false,
    salarySnippet: null,
    snippet: `<ul><li>${"Atención al cliente en horario de oficina. ".repeat(12)}</li></ul>`,
    sponsored: true,
    expired: false,
    urgentlyHiring: true,
    taxonomyAttributes: [],
  },
];

/** The offer opened by `vjk` in `/jobs?l=España&vjk=<key>`. */
export const OFFER_BODY = {
  jobKey: KEY_A,
  jobLocation: "Valdivia, Ciudad Imaginaria",
  jobInfoWrapperModel: {
    jobInfoModel: {
      jobInfoHeaderModel: {
        jobTitle: "Desarrollador/a React",
        companyName: "Ejemplo Software S.L.",
        formattedLocation: "Valdivia, Ciudad Imaginaria",
        subtitle: "Ejemplo Software S.L. - Valdivia",
        companyOverviewLink: "https://es.indeed.com/cmp/Ejemplo-Software",
        companyReviewLink: "https://es.indeed.com/cmp/Ejemplo-Software/reviews",
      },
      sanitizedJobDescription:
        "<p>Buscamos <b>desarrollo</b> front&nbsp;end.</p><ul><li>React &amp; TypeScript</li><li>Pruebas automáticas</li></ul><p>CV a rrhh@example.org o al 612 345 678.</p>",
      jobMetadataHeaderModel: { jobType: "Jornada completa" },
      structuredDataJobSummaryModel: { jobKey: KEY_A },
      viewJobDisplay: "DESKTOP_EMBEDDED",
    },
  },
  salaryInfoModel: { salaryText: "De 30.000 € a 40.000 € al año", currency: "EUR" },
  benefitsModel: { benefits: [{ label: "Horario flexible", key: "invented1" }, { label: "Teletrabajo parcial", key: "invented2" }] },
  hiringInsightsModel: { age: "Hace 2 días" },
};

/** A script assignment: the page writes the JSON, then `;` and a newline in practice. */
const assign = (target: string, value: unknown, terminator = ";\n"): string => `<script type="text/javascript">${target}=${JSON.stringify(value)}${terminator}</script>`;

interface PageOptions {
  results?: unknown[] | undefined;
  total?: number | undefined;
  body?: unknown;
  /** Drop the `;` and newline after the blobs, which the scanner must not depend on. */
  bare?: boolean | undefined;
}

/** A results page (or an offer page when `body` is given): both inline blobs inside realistic scripts. */
export function resultsPage({ results = CARDS, total = 2043, body, bare = false }: PageOptions = {}): string {
  const end = bare ? "" : ";\n";
  const initial: Record<string, unknown> = { totalJobCount: total, uniqueJobsCount: total, pageNum: 0, isLoggedIn: false };
  if (body !== undefined) initial.autoOpenTwoPaneViewjobResponse = { body };
  return [
    "<!DOCTYPE html><html lang=\"es\"><head><title>2.043 empleos de Desarrollador - Indeed</title>",
    CLOUDFLARE_SCRIPT,
    `<script>window.mosaic = window.mosaic || {}; window.mosaic.providerData = window.mosaic.providerData || {};</script>`,
    "</head><body><div id=\"mosaic-provider-jobcards\"></div>",
    assign('window.mosaic.providerData["mosaic-provider-jobcards"]', { metaData: { mosaicProviderJobCardsModel: { results, pageNumber: 1, what: "desarrollador", where: "", loggedIn: false } } }, end),
    assign("window._initialData", initial, end),
    "</body></html>",
  ].join("\n");
}

/** The detail of one offer, as `/jobs?l=España&vjk=<key>` returns it. */
export const offerPage = (body: unknown = OFFER_BODY): string => resultsPage({ results: [], body });

/** Cloudflare's own interstitial: the page is the check. */
export const CHALLENGE_PAGE = `<!DOCTYPE html><html lang="en-US"><head><title>Just a moment...</title></head><body><div id="challenge-form"></div>
<script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1?ray=0000000000000000"></script></body></html>`;

/** Indeed's anonymous bot detection: a small page that sends the visitor to the login. */
export const BOT_DETECTION_PAGE = `<!DOCTYPE html><html><head><title>Authenticating...</title></head><body>
<script>window.location.replace("/account/login?branding=login-required&from=bot-detection-anonymous&continue=%2Fjobs");</script></body></html>`;

/** The sign-in wall a page 2 request redirects to. */
export const SIGNIN_PAGE = `<!DOCTYPE html><html><head><title>Sign in | Indeed Accounts</title></head><body>
<form action="https://secure.indeed.com/auth?hl=es_ES&branding=page-two-signin"><input name="email"></form></body></html>`;

/** Any other page: a 404 or an unrelated notice. */
export const OTHER_PAGE = "<!DOCTYPE html><html><head><title>Not found</title></head><body><p>Nothing here.</p></body></html>";
