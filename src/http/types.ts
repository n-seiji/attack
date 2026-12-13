import type { HttpMethod } from "../constants.ts";

export interface RequestSpec {
  readonly method: HttpMethod;
  readonly path: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}

export interface HttpResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  /** true when the body was cut at maxResponseBytes */
  readonly bodyTruncated: boolean;
  /** pathname + search exactly as the guarded client sent it */
  readonly resolvedPath: string;
}

export interface ClientLimits {
  readonly maxRequests: number;
  readonly requestTimeoutMs: number;
  readonly maxResponseBytes: number;
}
