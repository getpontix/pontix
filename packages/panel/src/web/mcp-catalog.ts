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
];

export function catalogEntry(id: string): CatalogEntry | undefined {
  return MCP_CATALOG.find((entry) => entry.id === id);
}
