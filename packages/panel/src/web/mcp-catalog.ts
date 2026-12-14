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

export interface CatalogEntry {
  /** Also the suggested server name: lowercase letters, digits and dashes. */
  readonly id: string;
  readonly title: string;
  readonly description: CatalogText;
  /** Where the program's source and documentation live. */
  readonly source: string;
  readonly package: string;
  /** Exact, never a range or a tag. */
  readonly version: string;
  /** `npm view <package>@<version> dist.integrity`. */
  readonly integrity: string;
  readonly env: readonly CatalogEnvField[];
}

export const MCP_CATALOG: readonly CatalogEntry[] = [
  {
    id: "dokploy",
    title: "Dokploy",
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
];

export function catalogEntry(id: string): CatalogEntry | undefined {
  return MCP_CATALOG.find((entry) => entry.id === id);
}
