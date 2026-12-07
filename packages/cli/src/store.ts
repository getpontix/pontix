import { SecretStore } from "@pontix/core";

/**
 * The credential store at a path, or nothing when there is none to use.
 *
 * Nothing without a key, and nothing without a file unless `create` is set:
 * `login` is what writes the first credential, so it may start a store that is
 * not there yet (the walkthrough on a fresh npm install hit "No credential
 * store" with a key file named and a path that did not exist yet). Every other
 * command only reads one, and with no file has nothing to read.
 */
export function storeFor(path: string, key: string | undefined, create: boolean): SecretStore | undefined {
  if (key === undefined || (!create && !SecretStore.exists(path))) return undefined;
  return SecretStore.open(path, key);
}
