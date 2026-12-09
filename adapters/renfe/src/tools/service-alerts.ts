import { defineTool, z } from "@pontix/core/adapter";
import { fold } from "../gtfs.js";
import { ATTRIBUTION } from "../ids.js";
import { isCurrent, parseAlerts, type Alert } from "../realtime.js";
import type { RenfeSession } from "../session.js";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

export const serviceAlertsInput = z.object({
  query: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Only alerts whose text mentions every one of these words, e.g. 'Atocha' or 'C3 avería'"),
  limit: z.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT).describe(`Most alerts to return, at most ${MAX_LIMIT}`),
});

function iso(seconds: number | undefined): string | null {
  return seconds === undefined ? null : new Date(seconds * 1000).toISOString();
}

export function describeAlerts(alerts: readonly Alert[], input: z.infer<typeof serviceAlertsInput>, nowSeconds: number) {
  const words = input.query === undefined ? [] : fold(input.query).split(" ").filter((word) => word !== "");
  const matching = alerts
    .filter((alert) => isCurrent(alert, nowSeconds))
    .filter((alert) => {
      const haystack = fold(`${alert.header ?? ""} ${alert.text}`);
      return words.every((word) => haystack.includes(word));
    })
    // Newest first; an alert with no start is the oldest news there is.
    .sort((a, b) => (b.start ?? 0) - (a.start ?? 0));

  return {
    attribution: ATTRIBUTION,
    total: matching.length,
    alerts: matching.slice(0, input.limit).map((alert) => ({
      id: alert.id,
      ...(alert.header === undefined ? {} : { header: alert.header }),
      text: alert.text,
      since: iso(alert.start),
      until: iso(alert.end),
      routeIds: alert.routeIds,
      stopIds: alert.stopIds,
    })),
  };
}

export const serviceAlertsTool = defineTool<RenfeSession, typeof serviceAlertsInput>({
  name: "service_alerts",
  description:
    "Current service alerts published by Renfe: disruptions, delays, works and out-of-service lifts, newest first, " +
    "with the text, when each started and ended (null while open), and the route and stop ids it affects. " +
    "Optionally filter by words in the text. Alerts cover Cercanías as well as long-distance trains. " +
    "Data: Renfe (CC BY 4.0).",
  descriptions: {
    es:
      "Avisos de servicio vigentes que publica Renfe: incidencias, retrasos, obras y ascensores fuera de servicio, del más reciente al más antiguo, " +
      "con el texto, cuándo empezó y terminó cada uno (null mientras sigue abierto) y los ids de línea y de parada afectados. " +
      "Se puede filtrar por palabras del texto. Los avisos cubren Cercanías además de larga distancia. " +
      "Datos: Renfe (CC BY 4.0).",
  },
  input: serviceAlertsInput,
  readOnly: true,
  cacheTtlMs: 30_000,
  async execute(session, input) {
    const alerts = parseAlerts(await session.feed("alerts"));
    return describeAlerts(alerts, input, Math.floor(Date.now() / 1000));
  },
});
