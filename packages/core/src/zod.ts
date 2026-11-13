/**
 * The schema library, re-exported so that an adapter never declares it.
 *
 * An adapter is arbitrary code running in the operator's process, beside every
 * other adapter's credentials. Keeping it to one dependency is what makes
 * reviewing a connector written by somebody else a question about one package
 * rather than about a dependency tree, so core hands over everything an
 * adapter is allowed to use and `zod` is the only outside name on that list.
 *
 * Re-exported as a value, not `export type`: an adapter calls `z.object(...)`
 * to build its schemas, so the runtime object has to cross the boundary too.
 * That makes zod a real runtime dependency of core rather than a types-only
 * one, which is the intended cost.
 *
 * **There must be exactly one zod in the tree.** Two copies produce two sets of
 * classes, and a schema built by one fails every `instanceof` the other makes,
 * which surfaces as a schema that inexplicably does not work rather than as a
 * version conflict. `zod.test.ts` pins the identity so a second copy is a
 * failing test instead of a mystery.
 */
export { z } from "zod";
