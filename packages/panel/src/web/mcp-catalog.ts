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
        label: { en: "Tool set", es: "Conjunto de herramientas" },
        hint: {
          en: "deploy exposes the 119 tools for projects, applications, compose, domains and deployments, instead of all 604.",
          es: "deploy expone las 119 herramientas de proyectos, aplicaciones, compose, dominios y despliegues, en lugar de las 604.",
        },
      },
    ],
  },
];

export function catalogEntry(id: string): CatalogEntry | undefined {
  return MCP_CATALOG.find((entry) => entry.id === id);
}
