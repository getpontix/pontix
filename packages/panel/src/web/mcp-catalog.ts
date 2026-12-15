/**
 * The curated catalog of external MCP servers the panel offers.
 *
 * Bundled as data into the web page, so choosing an entry needs no request. Each
 * entry pins an exact npm version and its sha512 integrity: a maintainer reviews
 * a release, then bumps `version` and `integrity` here. The owner never types
 * either; picking an entry and filling in what is theirs (a URL, a key) saves the
 * same server the custom form would, with the integrity already pinned.
 *

 * Types and data only: nothing here reaches the server's modules.
 */

// A type, so nothing of core is bundled into the page. It is the connectors' own category
// type: one vocabulary, so a chip and its label mean the same on both catalogs.
import type { AdapterCategory } from "@pontix/core";

export interface CatalogText {
  readonly en: string;
  readonly es: string;
}

export interface CatalogEnvField {
  /** The environment variable the program reads. */
  readonly name: string;
  /** A secret is stored encrypted and sent as `secretValue`; a plain value as `value`. */
  readonly kind: "plain" | "secret";
  readonly required: boolean;
  /** Prefilled, and used when left as is. Only for a field that is not required. */
  readonly default?: string;
  readonly label: CatalogText;
  readonly hint: CatalogText;
  readonly placeholder?: string;
  /** A closed list of values, shown as a dropdown instead of a text box. Includes `default` when there is one. */
  readonly options?: readonly CatalogOption[];
}

export interface CatalogOption {
  readonly value: string;
  readonly label: CatalogText;
}

/** One header a remote entry sends: a secret the owner types, or a plain value the entry fixes. */
export interface CatalogHeader {
  readonly name: string;
  /** A secret is asked for and stored encrypted; a value is fixed by the entry and never asked. */
  readonly kind: "secret" | "value";
  /** Text put before a secret's value, such as `Bearer `. */
  readonly prefix?: string;
  /** The fixed value, for `kind: "value"` only. */
  readonly value?: string;
  readonly label: CatalogText;
  readonly hint: CatalogText;
  readonly required: boolean;
}

interface CatalogBase {
  /** Also the suggested server name: lowercase letters, digits and dashes. */
  readonly id: string;
  readonly title: string;
  readonly description: CatalogText;
  /** Which group of the catalog it is listed under; the same set the connectors use. */
  readonly category: AdapterCategory;
  /** Where the program's or the service's source and documentation live. */
  readonly source: string;
}

/** A remote server the vendor hosts: nothing is installed here, the entry fixes the address. */
export interface HttpCatalogEntry extends CatalogBase {
  readonly transport: "http";
  readonly url: string;
  readonly headers: readonly CatalogHeader[];
  /**
   * The service signs in with OAuth: the form asks nothing secret, and the server is added with
   * an empty `oauth` (plus this scope), so Pontix registers itself and the owner signs in from the card.
   */
  readonly oauth?: { readonly scope?: string };
}

export interface StdioCatalogEntry extends CatalogBase {
  readonly transport?: "stdio";
  readonly package: string;
  /** Exact, never a range or a tag. */
  readonly version: string;
  /** `npm view <package>@<version> dist.integrity`. */
  readonly integrity: string;
  /**
   * Which executable to run, for a package that ships several (`@hostinger/mcp`
   * has one per service). Without it the installer refuses to guess. Saved as the
   * server's `bin`, so it is checked there as the custom form's is.
   */
  readonly bin?: string;
  readonly env: readonly CatalogEnvField[];
}

export type CatalogEntry = StdioCatalogEntry | HttpCatalogEntry;

/** What the owner fills in for an entry: its variables, or the secret headers of a remote one. */
export function askedFields(entry: CatalogEntry): readonly CatalogEnvField[] {
  if (entry.transport !== "http") return entry.env;
  return entry.headers
    .filter((header) => header.kind === "secret")
    .map((header) => ({ name: header.name, kind: "secret" as const, required: header.required, label: header.label, hint: header.hint }));
}

/**
 * The one setting every Hostinger entry asks for. Required on purpose: without a
 * token the package opens an OAuth flow in a browser, which has no place in a
 * server process. The deprecated API_TOKEN and APITOKEN names are not offered.
 */
const HOSTINGER_TOKEN: CatalogEnvField = {
  name: "HOSTINGER_API_TOKEN",
  kind: "secret",
  required: true,
  label: { en: "Hostinger API token", es: "Token de API de Hostinger" },
  hint: {
    en: "In hPanel, open your profile's API section and create a token. A Hostinger token has no scopes: it can do everything your account can, so only the tools you switch on limit what your AI does. Stored encrypted; never shown again.",
    es: "En hPanel, abre la sección de API de tu perfil y crea un token. Un token de Hostinger no tiene permisos acotados: puede hacer todo lo que puede tu cuenta, así que solo las herramientas que actives limitan lo que hace tu IA. Se guarda cifrado y no se vuelve a mostrar.",
  },
};

export const MCP_CATALOG: readonly CatalogEntry[] = [
  {
    id: "dokploy",
    title: "Dokploy",
    category: "infrastructure",
    description: {
      en: "Manage your Dokploy projects, applications, compose stacks, domains and deployments from your AI.",
      es: "Gestiona desde tu IA los proyectos, aplicaciones, stacks de compose, dominios y despliegues de tu Dokploy.",
    },
    source: "https://github.com/Dokploy/mcp",
    package: "@dokploy/mcp",
    version: "0.30.7",
    integrity: "sha512-ObuUnqblas6m0UlWbNjem76ORJXXABaluH8MLyOFXBcvy6MqUX25GxE7SYesyi5VQB1FO2nGR1frRXUYTJMP1g==",
    env: [
      {
        name: "DOKPLOY_URL",
        kind: "plain",
        required: true,
        label: { en: "Your Dokploy URL", es: "La URL de tu Dokploy" },
        hint: {
          en: "The address you open Dokploy at, such as https://dokploy.example.com. It can be on another server; Pontix reaches it over the network.",
          es: "La dirección con la que abres Dokploy, por ejemplo https://dokploy.example.com. Puede estar en otro servidor; Pontix llega a ella por la red.",
        },
        placeholder: "https://dokploy.example.com",
      },
      {
        name: "DOKPLOY_API_KEY",
        kind: "secret",
        required: true,
        label: { en: "API key", es: "Clave de API" },
        hint: {
          en: "In Dokploy: Settings, Profile, API/CLI, generate a key. Stored encrypted; never shown again.",
          es: "En Dokploy: Settings, Profile, API/CLI, genera una clave. Se guarda cifrada y no se vuelve a mostrar.",
        },
      },
      {
        name: "DOKPLOY_TOOL_PRESET",
        kind: "plain",
        required: false,
        default: "deploy",
        label: { en: "Which tools to offer", es: "Qué herramientas ofrecer" },
        hint: {
          en: "Dokploy has 604 tools. Fewer tools keep your AI focused; you can still switch each one on or off after testing the connection.",
          es: "Dokploy tiene 604 herramientas. Con menos, tu IA se centra mejor; después de probar la conexión igual eliges una a una cuáles activar.",
        },
        // Counted from the tags in @dokploy/mcp 0.30.7 (build/server.js TOOL_PRESETS). An unknown value
        // falls back to all 604 there, which is why this is a closed list.
        options: [
          {
            value: "deploy",
            label: {
              en: "Deploying apps (recommended): projects, environments, servers, applications, compose, domains and deployments. 119 tools",
              es: "Desplegar apps (recomendado): proyectos, entornos, servidores, aplicaciones, compose, dominios y despliegues. 119 herramientas",
            },
          },
          {
            value: "minimal",
            label: { en: "Minimal: projects and applications only. 43 tools", es: "Mínimo: solo proyectos y aplicaciones. 43 herramientas" },
          },
          {
            value: "core",
            label: { en: "Core: projects, servers and applications. 62 tools", es: "Básico: proyectos, servidores y aplicaciones. 62 herramientas" },
          },
          {
            value: "databases",
            label: {
              en: "Databases: Postgres, MySQL, MariaDB, MongoDB, Redis and libSQL. 94 tools",
              es: "Bases de datos: Postgres, MySQL, MariaDB, MongoDB, Redis y libSQL. 94 herramientas",
            },
          },
          {
            value: "git",
            label: {
              en: "Git and registries: GitHub, GitLab, Bitbucket, Gitea, registries and SSH keys. 46 tools",
              es: "Git y registros: GitHub, GitLab, Bitbucket, Gitea, registros y claves SSH. 46 herramientas",
            },
          },
          {
            value: "all",
            label: { en: "Everything: all 604 tools, including settings, users and backups", es: "Todo: las 604 herramientas, incluidos ajustes, usuarios y copias de seguridad" },
          },
        ],
      },
    ],
  },
  {
    id: "sentry",
    title: "Sentry",
    category: "developer",
    description: {
      en: "Look into the errors, issues, traces and logs of your Sentry projects from your AI, on sentry.io or self-hosted.",
      es: "Investiga desde tu IA los errores, incidencias, trazas y registros de tus proyectos de Sentry, en sentry.io o en tu propio servidor.",
    },
    source: "https://github.com/getsentry/toolkit",
    package: "@sentry/mcp-server",
    version: "4.8.0",
    integrity: "sha512-XkBXHZ/Cr8TrcaAPfdL0IdDOm6xOFUB2Qz4N3BTUMlCI0t5sKt3frt7ojlByPPXN5DuNtAQ2JL87Va7KwbO7oQ==",
    env: [
      {
        name: "SENTRY_AUTH_TOKEN",
        kind: "secret",
        required: true,
        label: { en: "Auth token", es: "Token de autenticación" },
        hint: {
          en: "A personal token, created in your Sentry account settings. Give it read permissions only, unless you plan to turn on write tools. Stored encrypted; never shown again.",
          es: "Un token personal, creado en los ajustes de tu cuenta de Sentry. Dale solo permisos de lectura, salvo que vayas a activar herramientas de escritura. Se guarda cifrado y no se vuelve a mostrar.",
        },
      },
      {
        name: "SENTRY_URL",
        kind: "plain",
        required: false,
        label: { en: "Your Sentry URL", es: "La URL de tu Sentry" },
        hint: {
          en: "Only if you host Sentry yourself. Leave it empty for sentry.io.",
          es: "Solo si alojas Sentry tú mismo. Déjala vacía para sentry.io.",
        },
        placeholder: "https://sentry.example.com",
      },
      {
        name: "MCP_SKILLS",
        kind: "plain",
        required: false,
        default: "inspect",
        label: { en: "Which tools to offer", es: "Qué herramientas ofrecer" },
        hint: {
          en: "Even the smallest set is large. After testing the connection, switch off the tools you do not need to keep your AI focused.",
          es: "Incluso el conjunto más pequeño es grande. Después de probar la conexión, desactiva las herramientas que no necesites para que tu IA se centre mejor.",
        },
        // Counted with tools/list on @sentry/mcp-server 4.8.0. It refuses to start with an unknown skill,
        // which is why this is a closed list.
        options: [
          {
            value: "inspect",
            label: { en: "Looking into problems (recommended). 54 tools", es: "Investigar problemas (recomendado). 54 herramientas" },
          },
          {
            value: "inspect,triage",
            label: {
              en: "Looking into problems and updating issues. 58 tools",
              es: "Investigar problemas y actualizar incidencias. 58 herramientas",
            },
          },
          {
            value: "inspect,seer,docs,triage,project-management,snapshots",
            label: {
              en: "Everything: all 79 tools, including projects, teams, monitors and alerts",
              es: "Todo: las 79 herramientas, incluidos proyectos, equipos, monitores y alertas",
            },
          },
        ],
      },
      {
        name: "SENTRY_CLI_NO_TELEMETRY",
        kind: "plain",
        required: false,
        default: "1",
        label: { en: "Usage data", es: "Datos de uso" },
        hint: {
          en: "The program can send data about its own errors and usage to Sentry, the company.",
          es: "El programa puede enviar a Sentry, la empresa, datos sobre sus propios errores y su uso.",
        },
        options: [
          { value: "1", label: { en: "Do not send (recommended)", es: "No enviar (recomendado)" } },
          { value: "0", label: { en: "Send", es: "Enviar" } },
        ],
      },
    ],
  },
  {
    id: "brave-search",
    title: "Brave Search",
    category: "search",
    description: {
      en: "Let your AI search the web and the news with your own Brave Search API key.",
      es: "Deja que tu IA busque en la web y en las noticias con tu propia clave de la API de Brave Search.",
    },
    source: "https://github.com/brave/brave-search-mcp-server",
    package: "@brave/brave-search-mcp-server",
    version: "2.2.0",
    integrity: "sha512-1zklLPvVCqQKYN3GsdP4c/EBQ4MrcGHBDv3pFth8naoPEp9AKkJ9ns/2Y+0TUvAkMm73nd1dwXlENJkZZFTjSg==",
    env: [
      {
        name: "BRAVE_API_KEY",
        kind: "secret",
        required: true,
        label: { en: "API key", es: "Clave de API" },
        hint: {
          en: "Create it in the Brave Search API dashboard, at api-dashboard.search.brave.com. Searches count against your plan. Stored encrypted; never shown again.",
          es: "Créala en el panel de la API de Brave Search, en api-dashboard.search.brave.com. Las búsquedas cuentan en tu plan. Se guarda cifrada y no se vuelve a mostrar.",
        },
      },
      {
        name: "BRAVE_MCP_ENABLED_TOOLS",
        kind: "plain",
        required: false,
        default: "brave_web_search brave_news_search brave_llm_context",
        label: { en: "Which tools to offer", es: "Qué herramientas ofrecer" },
        hint: {
          en: "All of them only read. Summaries and answers need a Brave plan that includes them.",
          es: "Todas son solo de lectura. Los resúmenes y las respuestas necesitan un plan de Brave que los incluya.",
        },
        // Names from tools/list on @brave/brave-search-mcp-server 2.2.0, which refuses to start with an
        // unknown one. brave_place_search is apart because its definition alone is 86 KB of the 125 KB.
        options: [
          {
            value: "brave_web_search brave_news_search brave_llm_context",
            label: {
              en: "Web, news and page content for AI (recommended). 3 tools",
              es: "Web, noticias y contenido de páginas para IA (recomendado). 3 herramientas",
            },
          },
          {
            value:
              "brave_web_search brave_news_search brave_llm_context brave_image_search brave_video_search brave_local_search brave_summarizer brave_answers",
            label: {
              en: "Also images, videos, local businesses, summaries and answers. 8 tools",
              es: "También imágenes, vídeos, negocios locales, resúmenes y respuestas. 8 herramientas",
            },
          },
          {
            value:
              "brave_web_search brave_news_search brave_llm_context brave_image_search brave_video_search brave_local_search brave_summarizer brave_answers brave_place_search",
            label: {
              en: "Everything: adds place search, which takes a lot of your AI's context. 9 tools",
              es: "Todo: añade la búsqueda de lugares, que ocupa mucho contexto de tu IA. 9 herramientas",
            },
          },
        ],
      },
    ],
  },
  {
    id: "github",
    title: "GitHub",
    category: "developer",
    transport: "http",
    description: {
      en: "Lets your AI read and work with your GitHub repositories, issues and pull requests. It is limited to the repos, issues, pull_requests and users toolsets to keep the tool list short.",
      es: "Permite a tu IA consultar y trabajar con tus repositorios, issues y pull requests de GitHub. Se limita a los conjuntos de herramientas repos, issues, pull_requests y users para que la lista de herramientas sea corta.",
    },
    source: "https://github.com/github/github-mcp-server",
    url: "https://api.githubcopilot.com/mcp/",
    headers: [
      {
        name: "Authorization",
        kind: "secret",
        prefix: "Bearer ",
        required: true,
        label: { en: "Personal access token", es: "Token de acceso personal" },
        hint: {
          en: "Create a classic token at github.com/settings/tokens with the repo, read:org and read:user scopes, or a fine-grained token with read access to the repositories you choose. Organizations may need to approve it. Stored encrypted; never shown again.",
          es: "Crea un token clásico en github.com/settings/tokens con los permisos repo, read:org y read:user, o un token detallado (fine-grained) con acceso de lectura a los repositorios que elijas. Las organizaciones pueden tener que aprobarlo. Se guarda cifrado y no se vuelve a mostrar.",
        },
      },
      {
        name: "X-MCP-Toolsets",
        kind: "value",
        value: "repos,issues,pull_requests,users",
        required: true,
        label: { en: "Toolsets", es: "Conjuntos de herramientas" },
        hint: { en: "Fixed by this entry; edit the server afterwards to change it.", es: "Lo fija esta entrada; edita el servidor después para cambiarlo." },
      },
    ],
  },
  {
    id: "hostinger-dns",
    title: "Hostinger DNS",
    category: "infrastructure",
    description: {
      en: "Read the DNS records and snapshots of your Hostinger domains from your AI. Write and destructive tools stay off until you confirm them.",
      es: "Consulta desde tu IA los registros DNS y las instantáneas de tus dominios de Hostinger. Las herramientas que escriben o borran siguen desactivadas hasta que las confirmes.",
    },
    source: "https://github.com/hostinger/mcp",
    package: "@hostinger/mcp",
    version: "12.4.2",
    integrity: "sha512-H1zONnhKjBWT2iLtQnckJ61DsS2Qu2VHOU6XYyLTaaGnTZsHuOavqLimKoJ7c28sd3aYrrnXUPBx0bGON07evA==",
    // The package ships 18 executables, one per Hostinger service; each exposes the same seven tools
    // over only that service's operations. Without a name the installer refuses to pick one.
    bin: "hostinger-dns-mcp",
    env: [
      HOSTINGER_TOKEN,
    ],
  },
  {
    id: "hostinger-domains",
    title: "Hostinger Domains",
    category: "infrastructure",
    description: {
      en: "Read your Hostinger domain portfolio, availability, WHOIS contacts and forwarding from your AI. Write and destructive tools stay off until you confirm them.",
      es: "Consulta desde tu IA tu cartera de dominios de Hostinger, su disponibilidad, los contactos WHOIS y los reenvíos. Las herramientas que escriben o borran siguen desactivadas hasta que las confirmes.",
    },
    source: "https://github.com/hostinger/mcp",
    package: "@hostinger/mcp",
    version: "12.4.2",
    integrity: "sha512-H1zONnhKjBWT2iLtQnckJ61DsS2Qu2VHOU6XYyLTaaGnTZsHuOavqLimKoJ7c28sd3aYrrnXUPBx0bGON07evA==",
    // The package ships 18 executables, one per Hostinger service; each exposes the same seven tools
    // over only that service's operations. Without a name the installer refuses to pick one.
    bin: "hostinger-domains-mcp",
    env: [
      HOSTINGER_TOKEN,
    ],
  },
  {
    id: "hostinger-vps",
    title: "Hostinger VPS",
    category: "infrastructure",
    description: {
      en: "Read your Hostinger virtual machines, backups, firewalls and actions from your AI. Write and destructive tools stay off until you confirm them.",
      es: "Consulta desde tu IA tus máquinas virtuales de Hostinger, sus copias de seguridad, cortafuegos y acciones. Las herramientas que escriben o borran siguen desactivadas hasta que las confirmes.",
    },
    source: "https://github.com/hostinger/mcp",
    package: "@hostinger/mcp",
    version: "12.4.2",
    integrity: "sha512-H1zONnhKjBWT2iLtQnckJ61DsS2Qu2VHOU6XYyLTaaGnTZsHuOavqLimKoJ7c28sd3aYrrnXUPBx0bGON07evA==",
    // The package ships 18 executables, one per Hostinger service; each exposes the same seven tools
    // over only that service's operations. Without a name the installer refuses to pick one.
    bin: "hostinger-vps-mcp",
    env: [
      HOSTINGER_TOKEN,
    ],
  },
  {
    id: "notion",
    title: "Notion",
    category: "productivity",
    transport: "http",
    description: {
      en: "Read and edit your Notion pages and databases from your AI. You sign in through Notion; nothing is typed here.",
      es: "Lee y edita tus páginas y bases de datos de Notion desde tu IA. Inicias sesión a través de Notion; aquí no se escribe nada.",
    },
    source: "https://developers.notion.com/docs/mcp",
    url: "https://mcp.notion.com/mcp",
    headers: [],
    oauth: {},
  },
  {
    id: "todoist",
    title: "Todoist",
    category: "productivity",
    description: {
      en: "Read your Todoist tasks, projects, labels and comments from your AI. Write and destructive tools stay off until you confirm them. Its tool list is large (55 tools).",
      es: "Consulta desde tu IA tus tareas, proyectos, etiquetas y comentarios de Todoist. Las herramientas que escriben o borran siguen desactivadas hasta que las confirmes. Su lista de herramientas es grande (55).",
    },
    source: "https://github.com/todoist/todoist-mcp",
    package: "@todoist/mcp",
    version: "26.1.0",
    integrity: "sha512-d6DjI/pnyXJcAVuAm16APPRuVC9jV2kYISPHJrOhRcM1XvM3GZHpRRfyXVAOeTCVnN77Fs4YnImp3pvWUhVY9A==",
    // The package also ships an HTTP server bin; this runs the stdio one.
    bin: "todoist-mcp",
    env: [
      {
        name: "TODOIST_API_KEY",
        kind: "secret",
        required: true,
        label: { en: "Todoist API token", es: "Token de API de Todoist" },
        hint: {
          en: "In Todoist: Settings, Integrations, Developer, copy your API token. It acts as you, with access to everything in your account. Stored encrypted; never shown again.",
          es: "En Todoist: Ajustes, Integraciones, Desarrollador, copia tu token de API. Actúa como tú, con acceso a todo lo de tu cuenta. Se guarda cifrado y no se vuelve a mostrar.",
        },
      },
    ],
  },
];

export function catalogEntry(id: string): CatalogEntry | undefined {
  return MCP_CATALOG.find((entry) => entry.id === id);
}
