import type { CatalogueTool } from "../engine/index.js";

/**
 * The OpenAPI 3.1 document for the tools one token can see.
 *
 * Generated from the same view the listing gives, so it never shows a tool the
 * token cannot call or an account it may not use. One POST operation per tool,
 * with the tool's input schema as the request body.
 *
 * An external server's schema is whatever that server wrote: it may carry
 * `$schema`, `$id`, `$defs` or the older `definitions`, a `$ref` that points
 * into itself, or keywords of an older draft. Inside this document a schema is no
 * longer a root, so those would point nowhere or change what a reference means.
 * `embed` moves the definitions into `components.schemas`, repoints every
 * reference there and drops what only makes sense at a root.
 */

type Json = Record<string, unknown>;

export interface OpenApiOptions {
  readonly version: string;
}

const ERROR_RESPONSES: ReadonlyArray<readonly [string, string, string]> = [
  ["400", "BadRequest", "The input is not valid, or the body is not JSON."],
  ["401", "Unauthorized", "No token, or a token that is not valid, revoked or expired."],
  ["403", "Forbidden", "Refused: the operator's rules, this token's scope or its lack of write access, or the Host or Origin."],
  ["404", "NotFound", "There is no such tool, or this token cannot see it."],
  ["409", "Conflict", "The connector needs the owner first: sign in again, or pass a human check in the panel."],
  ["413", "TooLarge", "The body is larger than 1 MiB."],
  ["415", "UnsupportedMediaType", "The body is not application/json."],
  ["429", "TooManyRequests", "The module's request limit is reached. Wait for Retry-After seconds."],
  ["500", "InternalError", "The tool failed unexpectedly. The log of the server has the detail."],
  ["501", "NotSupported", "The connector cannot do this."],
  ["502", "BadGateway", "The service answered with something unusable, refused the credentials, or may or may not have acted (outcome_unknown: do not retry)."],
  ["503", "Unavailable", "The service is down or the account is not available."],
];

export function buildOpenApi(tools: readonly CatalogueTool[], options: OpenApiOptions): Json {
  const schemas: Record<string, unknown> = { ...fixedSchemas() };
  const paths: Record<string, unknown> = {
    "/api/v1/tools": {
      get: {
        operationId: "listTools",
        summary: "List the tools this token can use",
        tags: ["pontix"],
        responses: { "200": jsonResponse("The tools, without their input schemas.", { $ref: "#/components/schemas/ToolList" }), ...errorRefs(["401", "403", "500"]) },
      },
    },
    "/api/v1/tools/{name}": {
      get: {
        operationId: "getTool",
        summary: "Describe one tool, with its input schema",
        tags: ["pontix"],
        parameters: [{ name: "name", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": jsonResponse("The tool.", { $ref: "#/components/schemas/ToolDescription" }), ...errorRefs(["401", "403", "404", "500"]) },
      },
    },
    "/api/v1/openapi.json": {
      get: {
        operationId: "openapi",
        summary: "This document, for the tools this token can use",
        tags: ["pontix"],
        responses: { "200": { description: "An OpenAPI 3.1 document.", content: { "application/json": { schema: { type: "object" } } } }, ...errorRefs(["401", "403"]) },
      },
    },
  };

  paths["/api/v1/files/{area}/{ref}"] = {
    get: {
      operationId: "downloadFile",
      summary: "Download a file a tool stored",
      description:
        "The `area` and `ref` come from the `files` of a call's result. The file is sent as an attachment of unknown type. " +
        "A token whose scope limits tools or accounts is given only the files of those tools and accounts; " +
        "a file that is missing, expired or out of reach is a plain 404.",
      tags: ["pontix"],
      parameters: [
        { name: "area", in: "path", required: true, schema: { type: "string" } },
        { name: "ref", in: "path", required: true, schema: { type: "string" } },
      ],
      responses: {
        "200": { description: "The bytes.", content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } } },
        ...errorRefs(["401", "403", "404", "500"]),
      },
    },
  };

  const used = new Set<string>(Object.keys(schemas));
  const tags = new Map<string, true>([["pontix", true]]);
  for (const tool of tools) {
    const base = uniqueName(`Input_${componentName(tool.name)}`, used);
    schemas[base] = embedOrAnything(tool, base, schemas, used);
    tags.set(tool.moduleId, true);
    const required = Array.isArray(tool.inputJsonSchema["required"]) && tool.inputJsonSchema["required"].length > 0;
    paths[`/api/v1/tools/${encodeURIComponent(tool.name)}`] = {
      post: {
        operationId: tool.name,
        summary: firstSentence(tool.description),
        description: tool.description,
        tags: [tool.moduleId],
        ...(tool.readOnly ? {} : { "x-pontix-writes": true }),
        ...(tool.thirdPartyData === undefined ? {} : { "x-pontix-third-party-data": tool.thirdPartyData }),
        requestBody: { required, content: { "application/json": { schema: { $ref: `#/components/schemas/${base}` } } } },
        responses: {
          "200": jsonResponse("The result.", { $ref: "#/components/schemas/ToolResult" }),
          ...errorRefs(ERROR_RESPONSES.map(([status]) => status)),
        },
      },
    };
  }

  return {
    openapi: "3.1.0",
    info: {
      title: "Pontix API",
      version: options.version,
      description:
        "The tools of a Pontix server over HTTP. Every request carries `Authorization: Bearer <token>` with an API token; " +
        "the MCP token is not accepted. This document lists only what the token that asked for it can use.",
    },
    tags: [...tags.keys()].map((name) => ({ name })),
    paths,
    components: {
      securitySchemes: { bearer: { type: "http", scheme: "bearer", bearerFormat: "pontix_<token>" } },
      schemas,
      responses: Object.fromEntries(
        ERROR_RESPONSES.map(([status, name, description]) => [
          name,
          {
            description,
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
            ...(status === "429" ? { headers: { "Retry-After": { description: "Seconds to wait.", schema: { type: "integer", minimum: 1 } } } } : {}),
            ...(status === "401" ? { headers: { "WWW-Authenticate": { description: 'Always `Bearer realm="pontix-api"`.', schema: { type: "string" } } } } : {}),
          },
        ]),
      ),
    },
    security: [{ bearer: [] }],
  };
}

function errorRefs(statuses: readonly string[]): Json {
  const out: Json = {};
  for (const [status, name] of ERROR_RESPONSES) if (statuses.includes(status)) out[status] = { $ref: `#/components/responses/${name}` };
  return out;
}

function jsonResponse(description: string, schema: Json): Json {
  return { description, content: { "application/json": { schema } } };
}

function fixedSchemas(): Json {
  return {
    Error: {
      type: "object",
      required: ["error"],
      properties: {
        error: {
          type: "object",
          required: ["code", "message"],
          properties: {
            code: { type: "string", description: "What went wrong, for a program. For a tool's own failures: invalid_input, not_supported, auth_required, auth_failed, human_check_required, rate_limited, upstream_changed, upstream_unavailable, outcome_unknown, internal_error." },
            message: { type: "string" },
            reason: { type: "string", description: "Set when the refusal is the operator's rules, this token's scope or a wrong name rather than the tool's own failure." },
            retryAfterMs: { type: "integer", minimum: 0 },
          },
        },
      },
    },
    FileReference: {
      type: "object",
      required: ["area", "ref", "path"],
      properties: {
        area: { type: "string" },
        ref: { type: "string" },
        name: { type: "string" },
        mimeType: { type: "string" },
        size: { type: "integer", minimum: 0 },
        expiresAt: { type: "string", format: "date-time" },
        path: { type: "string", description: "Where to fetch it with this token: GET /api/v1/files/{area}/{ref}." },
      },
    },
    ToolResult: {
      type: "object",
      required: ["data", "cached"],
      properties: {
        data: { description: "What the tool returned." },
        account: { type: "string", description: "The account that answered. Absent for an external MCP server's tool." },
        cached: { type: "boolean", description: "Answered from the cache, so nothing went upstream." },
        files: { type: "array", items: { $ref: "#/components/schemas/FileReference" }, description: "Files the call stored, when it stored any." },
      },
    },
    ToolDescription: {
      type: "object",
      required: ["name", "module", "source", "description", "readOnly"],
      properties: {
        name: { type: "string" },
        module: { type: "string" },
        source: { type: "string", enum: ["connector", "mcp-server"] },
        description: { type: "string" },
        readOnly: { type: "boolean" },
        thirdPartyData: { type: "array", items: { type: "string" } },
        accounts: { type: "array", items: { type: "string" }, description: "The accounts this token may name, primary first." },
        inputSchema: { type: "object", description: "JSON Schema of the body of a call." },
      },
    },
    ToolList: {
      type: "object",
      required: ["tools"],
      properties: { tools: { type: "array", items: { $ref: "#/components/schemas/ToolDescription" } } },
    },
  };
}

/** A name a component may have: letters, digits, dot, dash, underscore. */
function componentName(raw: string): string {
  return raw.replace(/[^A-Za-z0-9._-]/g, "_");
}

function uniqueName(wanted: string, used: Set<string>): string {
  let name = wanted;
  for (let n = 2; used.has(name); n += 1) name = `${wanted}_${n}`;
  used.add(name);
  return name;
}

function firstSentence(text: string): string {
  const match = /^.{1,120}?[.!?](?=\s|$)/s.exec(text.trim());
  return (match?.[0] ?? text.trim().slice(0, 120)).trim();
}

/**
 * The tool's input schema embedded, or any object when it cannot be. The schema
 * of an external server is whatever that server wrote: one that cannot be made
 * to fit here (a reference that points nowhere, an escape that does not decode,
 * a cycle) must cost that tool its schema, not the whole document its other
 * tools. What was added on the way is dropped with it.
 */
function embedOrAnything(tool: CatalogueTool, base: string, schemas: Record<string, unknown>, used: Set<string>): Json {
  const added: Record<string, unknown> = {};
  const names = new Set(used);
  try {
    const embedded = embed(tool.inputJsonSchema, base, added, names);
    Object.assign(schemas, added);
    for (const name of names) used.add(name);
    return embedded;
  } catch {
    return { type: "object", description: "The input of this tool could not be described here; send what the tool documents." };
  }
}

/**
 * A schema that was written as a root, made fit to live under
 * `#/components/schemas/<base>`. Definitions go to their own components named
 * `<base>__<definition>`.
 */
function embed(schema: Json, base: string, schemas: Record<string, unknown>, used: Set<string>): Json {
  const defs: Record<string, unknown> = {
    ...asRecord(schema["definitions"]),
    ...asRecord(schema["$defs"]),
  };
  const names = new Map<string, string>();
  for (const key of Object.keys(defs)) names.set(key, uniqueName(`${base}__${componentName(key)}`, used));

  const repoint = (ref: string): string => {
    if (ref === "#") return `#/components/schemas/${base}`;
    if (!ref.startsWith("#/")) return ref;
    const match = /^#\/(?:\$defs|definitions)\/([^/]+)(\/.*)?$/.exec(ref);
    if (match !== null) {
      const target = names.get(decodePointer(match[1] as string));
      // A definition that is not there: left as it is it would point nowhere in this document.
      if (target === undefined) throw new Error("unresolvable reference");
      return `#/components/schemas/${target}${match[2] ?? ""}`;
    }
    // A pointer into the schema itself, now one level down.
    return `#/components/schemas/${base}${ref.slice(1)}`;
  };

  const { $schema: _schema, $id: _id, $defs: _d, definitions: _definitions, ...root } = schema;
  for (const [key, definition] of Object.entries(defs)) schemas[names.get(key) as string] = normalise(definition, repoint);
  return normalise(root, repoint) as Json;
}

const OPAQUE = new Set(["enum", "const", "default", "example", "examples"]);

/** Walks a schema, repointing references and rewriting what an older draft spelt differently. */
function normalise(node: unknown, repoint: (ref: string) => string): unknown {
  if (Array.isArray(node)) return node.map((item) => normalise(item, repoint));
  if (typeof node !== "object" || node === null) return node;

  const source = node as Json;
  const out: Json = {};
  for (const [key, value] of Object.entries(source)) {
    if (key === "$ref" && typeof value === "string") out[key] = repoint(value);
    else if (key === "$schema" || key === "$id" || key === "id") continue;
    // Data, not schema: an example that happens to hold a `$ref` is left as written.
    else if (OPAQUE.has(key)) out[key] = value;
    // Their values are names and schemas, not keywords: a property called `$id` stays.
    else if (key === "properties" || key === "patternProperties") out[key] = mapValues(value, repoint);
    else if (key === "$defs" || key === "definitions") out[key] = mapValues(value, repoint);
    else out[key] = normalise(value, repoint);
  }

  // Draft 4 spelt these as a flag next to `minimum` and `maximum`.
  draft4Bound(out, "minimum", "exclusiveMinimum");
  draft4Bound(out, "maximum", "exclusiveMaximum");
  // A list of schemas for `items` is a tuple, which 2020-12 calls `prefixItems`.
  if (Array.isArray(out["items"])) {
    out["prefixItems"] = out["items"];
    if ("additionalItems" in out) out["items"] = out["additionalItems"];
    else delete out["items"];
    delete out["additionalItems"];
  }
  return out;
}

/** `exclusiveMinimum: true` beside `minimum: 3` is `exclusiveMinimum: 3` now; `false` is just the plain bound. */
function draft4Bound(schema: Json, limit: "minimum" | "maximum", flag: "exclusiveMinimum" | "exclusiveMaximum"): void {
  const value = schema[flag];
  if (typeof value !== "boolean") return;
  if (value && typeof schema[limit] === "number") {
    schema[flag] = schema[limit];
    delete schema[limit];
  } else {
    delete schema[flag];
  }
}

function mapValues(value: unknown, repoint: (ref: string) => string): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, normalise(inner, repoint)]));
}

const asRecord = (value: unknown): Json => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {});
/** A JSON pointer part, decoded. A malformed percent escape is kept as written: it then names no definition. */
function decodePointer(part: string): string {
  let text = part;
  try {
    text = decodeURIComponent(part);
  } catch {
    // Not a valid escape: nothing to decode.
  }
  return text.replace(/~1/g, "/").replace(/~0/g, "~");
}
