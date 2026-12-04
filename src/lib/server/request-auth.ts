import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";

/** A verified OAuth access token for the current hosted-connector request only.
 * Kept on globalThis so every bundled copy of this module shares one store. */
const slot = globalThis as typeof globalThis & { __adaBearerStore?: AsyncLocalStorage<{ token: string }> };
const storage = slot.__adaBearerStore ??= new AsyncLocalStorage<{ token: string }>();
export const bearerToken = () => storage.getStore()?.token;
export const withBearerToken = <T>(token: string, run: () => Promise<T>) => storage.run({ token }, run);
