import { describe, expect, it } from "vitest";
import type { CatalogueTool } from "../engine/index.js";
import { buildOpenApi } from "./openapi.js";
import { checkDocument } from "./test-support/check-openapi.js";

type Json = Record<string, unknown>;

const tool = (name: string, schema: Json, extra: Partial<CatalogueTool> = {}): CatalogueTool => ({
  name,
  source: "connector",
  moduleId: name.split("_")[0] as string,
  toolName: name.split("_").slice(1).join("_"),
  description: `${name} does something. More text here.`,
  readOnly: true,
  inputJsonSchema: schema,
  invoke: async () => {
    throw new Error("not called");
  },
  ...extra,
});

describe("buildOpenApi", () => {
  it("has a POST operation per tool, tagged by module, with the bearer scheme and the error responses", () => {
    const doc = buildOpenApi(
      [
        tool("fuel_search", { type: "object", properties: { q: { type: "string" } }, required: ["q"] }),
        tool("fuel_send", { type: "object", properties: {} }, { readOnly: false, thirdPartyData: ["names"] }),
        tool("gcal_list", { type: "object", properties: {} }),
      ],
      { version: "1.2.3" },
    );
    expect(checkDocument(doc)).toEqual([]);
    const paths = doc["paths"] as Record<string, Json>;
    expect(Object.keys(paths)).toEqual(expect.arrayContaining(["/api/v1/files/{area}/{ref}", "/api/v1/tools/fuel_search", "/api/v1/tools/fuel_send", "/api/v1/tools/gcal_list"]));
    const search = (paths["/api/v1/tools/fuel_search"] as Json)["post"] as Json;
    expect(search).toMatchObject({ operationId: "fuel_search", tags: ["fuel"], summary: "fuel_search does something." });
    expect(search["requestBody"]).toMatchObject({ required: true });
    expect((paths["/api/v1/tools/fuel_send"] as Json)["post"]).toMatchObject({ "x-pontix-writes": true, "x-pontix-third-party-data": ["names"] });
    expect(Object.keys(search["responses"] as Json)).toEqual(expect.arrayContaining(["200", "400", "401", "403", "404", "409", "429", "502"]));
    expect(((doc["info"] as Json)["version"])).toBe("1.2.3");
  });

  it("is a valid document with no tools at all", () => {
    expect(checkDocument(buildOpenApi([], { version: "0" }))).toEqual([]);
  });

  it("keeps an external server's odd schema valid: $schema, $id, $defs, definitions, self references, older drafts", () => {
    const odd = {
      $schema: "http://json-schema.org/draft-07/schema#",
      $id: "https://example.test/schema.json",
      id: "old",
      type: "object",
      properties: {
        node: { $ref: "#/definitions/Node" },
        other: { $ref: "#/$defs/Other" },
        again: { $ref: "#/properties/node" },
        self: { $ref: "#" },
        id: { type: "string" },
        pair: { type: "array", items: [{ type: "string" }, { type: "number" }], additionalItems: false },
        age: { type: "integer", minimum: 0, exclusiveMinimum: true },
        cap: { type: "integer", maximum: 9, exclusiveMaximum: false },
        mode: { enum: ["a", { $ref: "kept as data" }], default: { $ref: "#/definitions/Node" } },
      },
      required: ["node"],
      definitions: { Node: { type: "object", properties: { next: { $ref: "#/definitions/Node" } } } },
      $defs: { Other: { type: "string" } },
    };
    const doc = buildOpenApi([tool("ext_odd", odd)], { version: "1" });
    expect(checkDocument(doc)).toEqual([]);

    const schemas = (doc["components"] as Json)["schemas"] as Record<string, Json>;
    const input = schemas["Input_ext_odd"] as Json;
    const properties = input["properties"] as Record<string, Json>;
    expect(properties["node"]).toEqual({ $ref: "#/components/schemas/Input_ext_odd__Node" });
    expect(properties["other"]).toEqual({ $ref: "#/components/schemas/Input_ext_odd__Other" });
    expect(properties["again"]).toEqual({ $ref: "#/components/schemas/Input_ext_odd/properties/node" });
    expect(properties["self"]).toEqual({ $ref: "#/components/schemas/Input_ext_odd" });
    // A property that is called `id` is still there.
    expect(properties["id"]).toEqual({ type: "string" });
    expect(properties["pair"]).toEqual({ type: "array", prefixItems: [{ type: "string" }, { type: "number" }], items: false });
    expect(properties["age"]).toEqual({ type: "integer", exclusiveMinimum: 0 });
    expect(properties["cap"]).toEqual({ type: "integer", maximum: 9 });
    // Data is not rewritten.
    expect((properties["mode"] as Json)["default"]).toEqual({ $ref: "#/definitions/Node" });
    expect(input).not.toHaveProperty("$schema");
    expect(input).not.toHaveProperty("definitions");
    expect(schemas["Input_ext_odd__Node"]).toEqual({
      type: "object",
      properties: { next: { $ref: "#/components/schemas/Input_ext_odd__Node" } },
    });
  });

  it("names components safely and apart, whatever the tool is called", () => {
    const doc = buildOpenApi(
      [tool("a_b c", { type: "object" }), tool("a_b-c", { type: "object" }), tool("a_b_c", { type: "object" })],
      { version: "1" },
    );
    expect(checkDocument(doc)).toEqual([]);
    const names = Object.keys((doc["components"] as Json)["schemas"] as Json).filter((name) => name.startsWith("Input_"));
    expect(new Set(names).size).toBe(3);
  });

  it("is not made invalid by a schema that is not an object or has nothing in it", () => {
    expect(checkDocument(buildOpenApi([tool("x_y", {}), tool("x_z", { type: "object", required: [] })], { version: "1" }))).toEqual([]);
  });

  it("gives a tool whose schema cannot be embedded an open object, and leaves the other tools alone", () => {
    const good = tool("ext_good", { type: "object", properties: { n: { type: "string" } }, $defs: { A: { type: "string" } } });
    const doc = buildOpenApi(
      [
        // A malformed percent escape in a pointer, one that names no definition, and a cycle.
        tool("ext_escape", { type: "object", properties: { a: { $ref: "#/$defs/%E0%A4%A" } }, $defs: { A: { type: "string" } } }),
        tool("ext_missing", { type: "object", properties: { a: { $ref: "#/definitions/Nope" } } }),
        tool("ext_cycle", (() => {
          const loop: Json = { type: "object" };
          loop["properties"] = { self: loop };
          return loop;
        })()),
        good,
      ],
      { version: "1" },
    );
    expect(checkDocument(doc)).toEqual([]);
    const schemas = (doc["components"] as Json)["schemas"] as Record<string, Json>;
    for (const name of ["ext_escape", "ext_missing", "ext_cycle"]) expect(schemas[`Input_${name}`]).toMatchObject({ type: "object" });
    expect(schemas["Input_ext_escape"]).not.toHaveProperty("properties");
    // What the failed one had started to add is not left behind.
    expect(Object.keys(schemas).filter((key) => key.startsWith("Input_ext_escape__"))).toEqual([]);
    expect(schemas["Input_ext_good"]).toMatchObject({ properties: { n: { type: "string" } } });
    expect(schemas["Input_ext_good__A"]).toEqual({ type: "string" });
    expect(Object.keys((doc["paths"] as Json))).toEqual(expect.arrayContaining(["/api/v1/tools/ext_escape", "/api/v1/tools/ext_good"]));
  });

  it("converts the draft-4 bounds and leaves the plain ones", () => {
    const doc = buildOpenApi(
      [
        tool("d_four", {
          type: "object",
          properties: {
            a: { type: "number", minimum: 3, exclusiveMinimum: true },
            b: { type: "number", maximum: 9, exclusiveMaximum: false },
            c: { type: "number", minimum: 1, maximum: 5 },
          },
        }),
      ],
      { version: "1" },
    );
    const properties = ((doc["components"] as Json)["schemas"] as Record<string, Json>)["Input_d_four"]?.["properties"] as Record<string, Json>;
    expect(properties["a"]).toEqual({ type: "number", exclusiveMinimum: 3 });
    expect(properties["b"]).toEqual({ type: "number", maximum: 9 });
    expect(properties["c"]).toEqual({ type: "number", minimum: 1, maximum: 5 });
  });
});
