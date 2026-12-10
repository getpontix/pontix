import { randomBytes } from "node:crypto";
import { HttpClient, PontixError, type AdapterContext } from "@pontix/core/adapter";
import { parseDwrReply } from "./dwr.js";
import { mapFareSearch, type FareSearchResult } from "./fares.js";
import { ADAPTER_ID } from "./ids.js";

/** Renfe's public sales site, the one anyone browsing renfe.com ends up on to buy a ticket. */
export const SALES_ORIGIN = "https://venta.renfe.com";

const HOME = "/vol/home.do";
const GENERATE_ID = "/vol/dwr/call/plaincall/__System.generateId.dwr";
const SEARCH = "/vol/buscarTren.do";
const RESULTS = "/vol/buscarTrenEnlaces.do";
const TRAINS = "/vol/dwr/call/plaincall/trainEnlacesManager.getTrainsList.dwr";

const BROWSER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

const QUEUE_MESSAGE =
  "Renfe has a waiting queue active right now, so its sales site is not answering searches. Try again later; " +
  "Pontix does not wait in or get around the queue.";

/** One end of a journey, as the sales site names it. */
export interface SalesPlace {
  /** The station code (the GTFS stop id, such as `17000`) or a city code (`MADRI`). */
  readonly code: string;
  /** The name shown on the site, upper case. */
  readonly name: string;
  /** `true` for a city that stands for all its stations. */
  readonly city: boolean;
}

export interface FareSearchParams {
  readonly origin: SalesPlace;
  readonly destination: SalesPlace;
  /** `YYYY-MM-DD`. */
  readonly date: string;
}

/** Where the site sends someone it has put in line, in the host names Queue-it serves from. */
function isQueueHost(host: string): boolean {
  return host === "queue-it.net" || host.endsWith(".queue-it.net") || host.endsWith(".queue-it.com");
}

function queued(): PontixError {
  return new PontixError("upstream_unavailable", QUEUE_MESSAGE, { adapterId: ADAPTER_ID });
}

/** A waiting room is a redirect off the sales site, or a response that says so; both end the search here. */
function assertNotQueued(response: Response): void {
  if (response.url !== "") {
    let host = "";
    try {
      host = new URL(response.url).hostname.toLowerCase();
    } catch {
      // An unreadable URL is not evidence of a queue; the checks after this one decide.
    }
    if (isQueueHost(host)) throw queued();
  }
  for (const name of response.headers.keys()) {
    if (name.toLowerCase().startsWith("x-queueit")) throw queued();
  }
}

/** The cookies of one search, in memory: nothing is kept between searches. */
class CookieJar {
  readonly #cookies = new Map<string, string>();

  store(response: Response): void {
    for (const line of response.headers.getSetCookie()) {
      const pair = line.split(";", 1)[0] ?? "";
      const at = pair.indexOf("=");
      if (at <= 0) continue;
      const name = pair.slice(0, at).trim();
      const value = pair.slice(at + 1).trim();
      // An expired cookie is a deletion.
      if (value === "" || /;\s*max-age=0\b/i.test(line)) this.#cookies.delete(name);
      else this.#cookies.set(name, value);
    }
  }

  header(): string {
    return [...this.#cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }
}

function dwrBody(lines: readonly string[]): string {
  return `${lines.join("\n")}\n`;
}

function slashDate(isoDate: string): string {
  const [year, month, day] = isoDate.split("-");
  return `${day}/${month}/${year}`;
}

/** The name the site shows: a city stands for all its stations. */
function siteName(place: SalesPlace): string {
  return place.city ? `${place.name} (TODAS)` : place.name;
}

function cdgo(place: SalesPlace): string {
  return place.city ? `0071,${place.code},null` : `0071,${place.code},${place.code}`;
}

/**
 * Searches one-way fares on the sales site, as a visitor with no account would.
 *
 * Five steps, one session: the home page (cookies), a DWR call for a script
 * session id, the search form, its results page, and the DWR call that lists the
 * trains with their prices. The cookies live in this function and nowhere else.
 *
 * A waiting room (Queue-it) is reported and left alone: no retry, no token, no
 * waiting. Any answer that is not the one expected is `upstream_changed` or
 * `upstream_unavailable`, never a guess.
 */
export class SalesSite {
  readonly #http: HttpClient;

  constructor(context: AdapterContext) {
    this.#http = new HttpClient({
      baseUrl: SALES_ORIGIN,
      adapterId: ADAPTER_ID,
      limiter: context.limiter,
      logger: context.logger,
      // One pass, no repeats: a 503 here can be a waiting room or maintenance, and asking again is
      // exactly what would make a queue longer.
      maxRetries: 0,
      timeoutMs: 30_000,
      defaultHeaders: { "user-agent": BROWSER_AGENT, "accept-language": "es-ES,es;q=0.9" },
    });
  }

  async searchFares(params: FareSearchParams): Promise<FareSearchResult> {
    const jar = new CookieJar();
    const send = async (path: string, init: { method?: "GET" | "POST"; headers?: Record<string, string>; body?: string }) => {
      const cookie = jar.header();
      let response: Response;
      try {
        response = await this.#http.request(path, {
          ...(init.method === undefined ? {} : { method: init.method }),
          ...(init.body === undefined ? {} : { body: init.body }),
          // Everything on this site is a read, so repeating one is harmless; the client is set not to anyway.
          safeToRepeat: true,
          headers: { ...(cookie === "" ? {} : { cookie }), ...init.headers },
        });
      } catch (error) {
        if (error instanceof PontixError && (error.upstreamStatus === 401 || error.upstreamStatus === 403)) {
          throw new PontixError(
            "upstream_unavailable",
            `Renfe's sales site refused the request (${error.upstreamStatus}). Pontix does not try to get around that; try again later.`,
            { adapterId: ADAPTER_ID, upstreamStatus: error.upstreamStatus, cause: error },
          );
        }
        throw error;
      }
      assertNotQueued(response);
      jar.store(response);
      return response;
    };

    // 1. The home page: the cookies the later steps need.
    const home = await send(HOME, {});
    await home.body?.cancel();

    // 2. DWR hands out a session id, to be sent back with every call.
    const idReply = await send(GENERATE_ID, {
      method: "POST",
      headers: { "content-type": "text/plain", referer: `${SALES_ORIGIN}${HOME}` },
      body: dwrBody([
        "callCount=1",
        "c0-scriptName=__System",
        "c0-methodName=generateId",
        "c0-id=0",
        "batchId=0",
        "instanceId=0",
        `page=${encodeURIComponent(HOME)}`,
        "scriptSessionId=",
        "windowName=",
      ]),
    });
    const sessionId = await this.#readDwr(idReply);
    if (typeof sessionId !== "string" || !/^[\w$*.-]{8,128}$/.test(sessionId)) {
      throw new PontixError("upstream_changed", "Renfe's sales site did not hand out a session id", { adapterId: ADAPTER_ID });
    }
    const scriptSessionId = `${sessionId}/${randomBytes(8).toString("hex")}`;

    // 3 and 4. The search form answers with a redirect to the results page, which `fetch` follows.
    const date = slashDate(params.date);
    const form = new URLSearchParams({
      tipoBusqueda: "autocomplete",
      currenLocation: "menuBusqueda",
      vengoderenfecom: "SI",
      desOrigen: siteName(params.origin),
      desDestino: siteName(params.destination),
      cdgoOrigen: cdgo(params.origin),
      cdgoDestino: cdgo(params.destination),
      idiomaBusqueda: "ES",
      FechaIdaSel: date,
      FechaVueltaSel: "",
      _fechaIdaVisual: date,
      _fechaVueltaVisual: "",
      minPriceDeparture: "false",
      minPriceReturn: "false",
      adultos_: "1",
      ninos_: "0",
      ninosMenores: "0",
      codPromocional: "",
      plazaH: "false",
      sinEnlace: "false",
      conMascota: "false",
      conBicicleta: "false",
      asistencia: "false",
      franjaHoraI: "",
      franjaHoraV: "",
      Idioma: "es",
      Pais: "ES",
    });
    const results = await send(SEARCH, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", referer: `${SALES_ORIGIN}${HOME}` },
      body: form.toString(),
    });
    await results.body?.cancel();
    if (!results.url.includes(RESULTS)) {
      throw new PontixError(
        "upstream_changed",
        "Renfe's sales site did not accept the search: it did not lead to the results page",
        { adapterId: ADAPTER_ID },
      );
    }

    // 5. The trains, with their prices.
    const trains = await send(TRAINS, {
      method: "POST",
      headers: { "content-type": "text/plain", referer: `${SALES_ORIGIN}${RESULTS}` },
      body: dwrBody([
        "callCount=1",
        "windowName=",
        "c0-scriptName=trainEnlacesManager",
        "c0-methodName=getTrainsList",
        "c0-id=0",
        "c0-e1=string:false",
        "c0-e2=string:false",
        "c0-e3=string:false",
        "c0-e4=string:",
        "c0-e5=string:",
        "c0-e6=string:",
        "c0-e7=string:",
        `c0-e8=string:${encodeURIComponent(date)}`,
        "c0-e9=string:",
        "c0-e10=string:1",
        "c0-e11=string:0",
        "c0-e12=string:0",
        "c0-e13=string:I",
        "c0-e14=string:",
        "c0-e15=string:false",
        "c0-e16=string:false",
        `c0-e17=string:${params.origin.code}`,
        `c0-e18=string:${params.destination.code}`,
        "c0-e19=string:",
        "c0-param0=Object_Object:{atendo:reference:c0-e1, sinEnlace:reference:c0-e2, plazaH:reference:c0-e3, tipoFranjaI:reference:c0-e4, tipoFranjaV:reference:c0-e5, horaFranjaIda:reference:c0-e6, horaFranjaVuelta:reference:c0-e7, fechaSalida:reference:c0-e8, fechaVuelta:reference:c0-e9, adultos:reference:c0-e10, ninos:reference:c0-e11, ninosMenores:reference:c0-e12, trayecto:reference:c0-e13, idaVuelta:reference:c0-e14, conMascota:reference:c0-e15, conBicicleta:reference:c0-e16, origen:reference:c0-e17, destino:reference:c0-e18, codPromo:reference:c0-e19}",
        "batchId=1",
        "instanceId=0",
        `page=${encodeURIComponent(RESULTS)}`,
        `scriptSessionId=${scriptSessionId}`,
      ]),
    });
    return mapFareSearch(await this.#readDwr(trains));
  }

  /** A DWR reply's value; a body that is not one is a queue page or a changed site, and says which. */
  async #readDwr(response: Response): Promise<ReturnType<typeof parseDwrReply>> {
    const body = await response.text();
    try {
      return parseDwrReply(body);
    } catch (error) {
      if (/queue-?it/i.test(body) && !/handleCallback/.test(body)) throw queued();
      throw error;
    }
  }
}
