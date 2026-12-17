import { FORBIDDEN_REQUEST_HEADERS } from "../constants.ts";
import { BlockedRequestError } from "./errors.ts";

export const assertSafeHeaders = (headers: Readonly<Record<string, string>> | undefined): void => {
  for (const name of Object.keys(headers ?? {})) {
    if (FORBIDDEN_REQUEST_HEADERS.some((f) => f === name.toLowerCase())) {
      throw new BlockedRequestError(`ヘッダ ${name} は指定できません`);
    }
  }
};

/** Resolves `path` against `base`; a path that changes the origin while resolving ("//evil.com", "\\evil.com") is rejected. */
export const resolveAgainst = (base: string, path: string): URL => {
  // A path that does not start with "/" could be read as an absolute URL or a host.
  if (!path.startsWith("/")) throw new BlockedRequestError(`path は "/" で始まる必要があります: ${JSON.stringify(path)}`);
  let resolved: URL;
  try {
    resolved = new URL(path, base);
  } catch (cause) {
    throw new BlockedRequestError(`path を解釈できません: ${JSON.stringify(path)}`, { cause });
  }
  if (resolved.origin !== new URL(base).origin) {
    throw new BlockedRequestError(`path が ${base} の外を指しています: ${resolved.origin}`);
  }
  return resolved;
};

export const normalizedPath = (url: URL): string => url.pathname + url.search;

// Compared decoded and case-insensitively because the target (Express) routes "/api/%43hallenges" and "/API/challenges" alike.
const comparable = (pathname: string): string => {
  try {
    const segments: string[] = [];
    for (const segment of decodeURIComponent(pathname).toLowerCase().replaceAll("\\", "/").split("/")) {
      if (segment === "" || segment === ".") continue;
      if (segment === "..") segments.pop();
      else segments.push(segment);
    }
    return `/${segments.join("/")}`;
  } catch (cause) {
    throw new BlockedRequestError(`path をデコードできません: ${JSON.stringify(pathname)}`, { cause });
  }
};

export const assertNotDenied = (url: URL, deniedPaths: readonly string[]): void => {
  const path = comparable(url.pathname);
  for (const denied of deniedPaths) {
    const d = denied.toLowerCase().replace(/\/+$/, "");
    if (path === d || path.startsWith(`${d}/`)) {
      throw new BlockedRequestError(`${denied} へのリクエストは禁止されています (targets.json の deniedPaths)`);
    }
  }
};
