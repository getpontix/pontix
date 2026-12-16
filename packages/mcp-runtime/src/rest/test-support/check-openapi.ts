type Json = Record<string, unknown>;

/**
 * A structural check of an OpenAPI 3.1 document, by hand: no validator is a
 * dependency of this package. It checks what a consumer breaks on, not the whole
 * of the JSON Schema meta-schema.
 */
export function checkDocument(doc: Json): string[] {
  const problems: string[] = [];
  if (doc["openapi"] !== "3.1.0") problems.push("openapi version");
  const info = doc["info"] as Json | undefined;
  if (typeof info?.["title"] !== "string" || typeof info["version"] !== "string") problems.push("info");

  const components = (doc["components"] ?? {}) as Json;
  const schemas = (components["schemas"] ?? {}) as Json;
  const responses = (components["responses"] ?? {}) as Json;
  const operationIds = new Set<string>();
  const tags = new Set(((doc["tags"] ?? []) as { name: string }[]).map((tag) => tag.name));

  for (const name of [...Object.keys(schemas), ...Object.keys(responses)]) {
    if (!/^[A-Za-z0-9._-]+$/.test(name)) problems.push(`component name ${name}`);
  }

  const resolve = (ref: string): boolean => {
    if (!ref.startsWith("#/")) return true;
    let node: unknown = doc;
    for (const part of ref.slice(2).split("/")) {
      const key = decodeURIComponent(part).replace(/~1/g, "/").replace(/~0/g, "~");
      if (typeof node !== "object" || node === null || !(key in node)) return false;
      node = (node as Json)[key];
    }
    return true;
  };

  const walk = (node: unknown, where: string, inSchema: boolean): void => {
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item, `${where}[${index}]`, inSchema));
      return;
    }
    if (typeof node !== "object" || node === null) return;
    const object = node as Json;
    if (typeof object["$ref"] === "string" && !resolve(object["$ref"])) problems.push(`${where}: $ref ${object["$ref"]} does not resolve`);
    if (inSchema) {
      for (const forbidden of ["$schema", "$id", "$defs", "definitions"]) {
        if (forbidden in object && !isDataKey(where)) problems.push(`${where}: ${forbidden} inside a schema`);
      }
      if (Array.isArray(object["items"])) problems.push(`${where}: items is a list`);
      if (typeof object["exclusiveMinimum"] === "boolean" || typeof object["exclusiveMaximum"] === "boolean") problems.push(`${where}: boolean exclusive bound`);
      if ("required" in object && !(Array.isArray(object["required"]) && object["required"].every((item) => typeof item === "string"))) {
        problems.push(`${where}: required`);
      }
    }
    for (const [key, value] of Object.entries(object)) {
      // `properties` holds names, not keywords.
      const child = inSchema && (key === "properties" || key === "patternProperties");
      if (child && typeof value === "object" && value !== null) {
        for (const [name, schema] of Object.entries(value)) walk(schema, `${where}.${key}.${name}`, true);
      } else if (key === "enum" || key === "const" || key === "default" || key === "example" || key === "examples") {
        continue;
      } else {
        walk(value, `${where}.${key}`, inSchema || key === "schema" || where.startsWith("components.schemas"));
      }
    }
  };
  const isDataKey = (where: string): boolean => /\.(enum|const|default|examples?)(\.|\[|$)/.test(where);
  walk(doc["paths"], "paths", false);
  walk(schemas, "components.schemas", true);
  walk(responses, "components.responses", false);

  for (const [path, item] of Object.entries((doc["paths"] ?? {}) as Json)) {
    if (!path.startsWith("/")) problems.push(`path ${path}`);
    for (const [method, operation] of Object.entries(item as Json)) {
      const op = operation as Json;
      if (!["get", "post"].includes(method)) problems.push(`${path}: method ${method}`);
      const id = op["operationId"];
      if (typeof id !== "string" || operationIds.has(id)) problems.push(`${path}: operationId ${String(id)}`);
      else operationIds.add(id);
      if (typeof op["responses"] !== "object" || op["responses"] === null) problems.push(`${path}: responses`);
      for (const tag of (op["tags"] ?? []) as string[]) if (!tags.has(tag)) problems.push(`${path}: tag ${tag} is not declared`);
    }
  }
  const scheme = ((components["securitySchemes"] ?? {}) as Json)["bearer"] as Json | undefined;
  if (scheme?.["type"] !== "http" || scheme["scheme"] !== "bearer") problems.push("bearer scheme");
  return problems;
}
