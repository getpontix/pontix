import type { Adapter, AdapterSession } from "@conduit/core";

/**
 * Adapters are loaded by package name at runtime rather than imported
 * statically: installing a connector must not require rebuilding the CLI,
 * and a broken adapter must not stop the others from loading.
 */
export async function loadAdapter(id: string): Promise<Adapter<AdapterSession>> {
  const packageName = `@conduit/adapter-${id}`;
  let module: { default?: unknown };
  try {
    module = (await import(packageName)) as { default?: unknown };
  } catch (cause) {
    throw new Error(`Adapter "${id}" is not installed. Try: pnpm add ${packageName}`, { cause });
  }

  const adapter = module.default;
  if (!isAdapter(adapter)) {
    throw new Error(`Package ${packageName} does not default-export a valid adapter`);
  }
  return adapter;
}

function isAdapter(value: unknown): value is Adapter<AdapterSession> {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<Adapter<AdapterSession>>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.createSession === "function" &&
    Array.isArray(candidate.tools)
  );
}
