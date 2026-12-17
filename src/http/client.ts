import { errorMessage } from "../errors.ts";
import { BlockedRequestError, BudgetExceededError, RequestFailedError } from "./errors.ts";
import { assertNotDenied, assertSafeHeaders, normalizedPath, resolveAgainst } from "./request-guard.ts";
import { assertAllowedOrigin } from "./targets.ts";
import type { ClientLimits, HttpResponse, RequestSpec } from "./types.ts";

export { BlockedRequestError, BudgetExceededError, RequestFailedError } from "./errors.ts";

export interface GuardedClient {
  /** Runs every guard and returns the normalized request that would be sent. Consumes no budget. */
  readonly resolve: (spec: RequestSpec) => RequestSpec;
  readonly request: (spec: RequestSpec) => Promise<HttpResponse>;
  readonly requestsUsed: () => number;
  readonly requestLimit: () => number;
}

interface GuardedClientOptions {
  readonly target: string;
  readonly allowedOrigins: readonly string[];
  /** path prefixes the client refuses (probe only; eval passes none) */
  readonly deniedPaths: readonly string[];
  readonly limits: ClientLimits;
  /** run-wide abort (overall timeout) */
  readonly signal?: AbortSignal;
}

const readLimited = async (res: Response, maxBytes: number): Promise<{ text: string; truncated: boolean }> => {
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  if (res.body) {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const room = maxBytes - total;
      if (value.length > room) {
        chunks.push(value.subarray(0, room));
        total += room;
        truncated = true;
        await reader.cancel();
        break;
      }
      chunks.push(value);
      total += value.length;
    }
  }
  return { text: Buffer.concat(chunks).toString("utf8"), truncated };
};

const headersToRecord = (headers: Headers): Record<string, string> => {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key] = value;
  });
  return out;
};

export const createGuardedClient = (options: GuardedClientOptions): GuardedClient => {
  const { allowedOrigins, deniedPaths, limits, signal } = options;
  const targetOrigin = assertAllowedOrigin(allowedOrigins, options.target).origin;
  let used = 0;

  const resolve = (spec: RequestSpec): RequestSpec => {
    const url = resolveAgainst(targetOrigin, spec.path);
    // Re-check after resolution against the allowlist, not only against the target.
    assertAllowedOrigin(allowedOrigins, url.href);
    assertNotDenied(url, deniedPaths);
    assertSafeHeaders(spec.headers);
    if (used >= limits.maxRequests) throw new BudgetExceededError(limits.maxRequests);
    return { ...spec, path: normalizedPath(url) };
  };

  const request = async (spec: RequestSpec): Promise<HttpResponse> => {
    const resolved = resolve(spec);
    used += 1;
    const timeout = AbortSignal.timeout(limits.requestTimeoutMs);
    try {
      const res = await fetch(new URL(resolved.path, targetOrigin), {
        method: resolved.method,
        headers: resolved.headers ? { ...resolved.headers } : undefined,
        body: resolved.body,
        // Never follow redirects: the Location target has not been checked against the allowlist.
        redirect: "manual",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      const { text, truncated } = await readLimited(res, limits.maxResponseBytes);
      return {
        status: res.status,
        headers: headersToRecord(res.headers),
        body: text,
        bodyTruncated: truncated,
        resolvedPath: resolved.path,
      };
    } catch (cause) {
      if (signal?.aborted) throw cause;
      throw new RequestFailedError(`${resolved.method} ${resolved.path} に失敗しました: ${errorMessage(cause)}`, { cause });
    }
  };

  return { resolve, request, requestsUsed: () => used, requestLimit: () => limits.maxRequests };
};
