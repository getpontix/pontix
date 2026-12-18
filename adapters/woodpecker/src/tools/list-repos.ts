import { applyMapper, defineTool, upstreamChanged, z } from "@pontix/core/adapter";
import { ADAPTER_ID, MAPPERS } from "../mappers.js";
import type { WoodpeckerSession } from "../session.js";
import { LIMITS, repoId, webUrl } from "../shapes.js";
import { instant, oneLine } from "../text.js";

export const listReposInput = z.object({
  filter: z.string().trim().min(1).max(100).optional().describe("Only repositories whose full name contains this text, ignoring case"),
  limit: z.number().int().min(1).max(200).default(50).describe("Most repositories to return (at most 200)"),
});

const lastPipeline = z.object({
  number: z.number().int(),
  status: z.string(),
  event: z.string().nullable(),
  branch: z.string().nullable(),
  createdAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  url: z.string(),
});

const repoEntry = z.object({
  fullName: z.string(),
  defaultBranch: z.string().nullable(),
  private: z.boolean().nullable(),
  url: z.string(),
  /** Null for a repository that never ran a pipeline. */
  lastPipeline: lastPipeline.nullable(),
});

export const repoList = z.object({
  /** Repositories that matched, before `limit` cut them. */
  total: z.number().int(),
  returned: z.number().int(),
  truncated: z.boolean(),
  repos: z.array(repoEntry),
});

export type RepoList = z.infer<typeof repoList>;

/** Maps the user's repository list, keeps the ones whose name matches and cuts it to `limit`. */
export function toRepoList(payload: unknown, serverUrl: string, input: { filter?: string | undefined; limit: number }): RepoList {
  if (!Array.isArray(payload)) {
    // The list is a bare array; the mapper would also accept an envelope, which this endpoint does not have.
    throw upstreamChanged(ADAPTER_ID, "The repository list", payload);
  }
  const { repos } = applyMapper(MAPPERS, "repoList", payload, ADAPTER_ID) as { repos: Record<string, unknown>[] };
  const wanted = input.filter?.toLowerCase();

  const matching = repos.filter((repo) => wanted === undefined || String(repo["fullName"]).toLowerCase().includes(wanted));
  // A `last_pipeline` that is there but has lost its number or status is a changed shape, and must not read as "never ran one".
  payload.forEach((row, index) => {
    const last = (row as Record<string, unknown> | null)?.["last_pipeline"];
    const mapped = repos[index];
    if (last !== undefined && last !== null && (typeof mapped?.["lastNumber"] !== "number" || typeof mapped["lastStatus"] !== "string")) {
      throw upstreamChanged(ADAPTER_ID, "A repository's last pipeline", last);
    }
  });
  const entries = matching.slice(0, input.limit).map((repo) => {
    const id = repoId(repo["id"], repo);
    const number = repo["lastNumber"];
    return {
      fullName: oneLine(repo["fullName"], LIMITS.name * 2),
      defaultBranch: oneLine(repo["defaultBranch"], LIMITS.name),
      private: typeof repo["private"] === "boolean" ? repo["private"] : null,
      url: webUrl(serverUrl, `repos/${id}`),
      lastPipeline:
        typeof number === "number" && typeof repo["lastStatus"] === "string"
          ? {
              number,
              status: oneLine(repo["lastStatus"], LIMITS.name),
              event: oneLine(repo["lastEvent"], LIMITS.name),
              branch: oneLine(repo["lastBranch"], LIMITS.subject),
              createdAt: instant(repo["lastCreated"]),
              finishedAt: instant(repo["lastFinished"]),
              url: webUrl(serverUrl, `repos/${id}/pipeline/${number}`),
            }
          : null,
    };
  });

  return repoList.parse({ total: matching.length, returned: entries.length, truncated: matching.length > entries.length, repos: entries });
}

export const listRepos = defineTool<WoodpeckerSession, typeof listReposInput>({
  name: "list_repos",
  description:
    "List the repositories that are active in your Woodpecker CI, each with its full name (owner/name), default branch, " +
    "whether it is private, its web address and the status of its latest pipeline (number, status, event, branch, when it " +
    "was created and finished). Use it to find the owner/name the other tools take, or to see at a glance which repositories " +
    "are failing. Status is one of pending, running, success, failure, killed, canceled, error, blocked, declined, skipped. " +
    "A repository that never ran a pipeline has lastPipeline null. Read-only.",
  descriptions: {
    es:
      "Lista los repositorios activos en tu Woodpecker CI, cada uno con su nombre completo (owner/name), rama por defecto, " +
      "si es privado, su dirección web y el estado de su último pipeline (número, estado, evento, rama, cuándo se creó y cuándo " +
      "terminó). Úsala para encontrar el owner/name que piden las otras herramientas, o para ver de un vistazo qué repositorios " +
      "fallan. El estado es uno de pending, running, success, failure, killed, canceled, error, blocked, declined, skipped. " +
      "Un repositorio que nunca ejecutó un pipeline tiene lastPipeline null. Solo lectura.",
  },
  input: listReposInput,
  readOnly: true,
  cacheTtlMs: 30_000,
  async execute(session, input) {
    const payload = await session.get("/user/repos", { what: "listing the repositories" });
    return toRepoList(payload, session.serverUrl, input);
  },
});
