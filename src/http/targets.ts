import { readFileSync } from "node:fs";
import { UserError } from "../errors.ts";
import { asObject, asString, asStringArray, parseJson, ValidationError } from "../validation.ts";
import { BlockedRequestError } from "./errors.ts";

interface TargetsConfig {
  readonly defaultTarget: string;
  readonly allowedOrigins: readonly string[];
  readonly deniedPaths: readonly string[];
}

const ALLOWED_SCHEMES = ["http:", "https:"];

const parseUrl = (raw: string): URL => {
  try {
    return new URL(raw);
  } catch (cause) {
    throw new BlockedRequestError(`URL ${JSON.stringify(raw)} を解釈できません`, { cause });
  }
};

/** Throws unless `rawUrl` parses and its origin (scheme+host+port) is exactly one of `allowedOrigins`. */
export const assertAllowedOrigin = (allowedOrigins: readonly string[], rawUrl: string): URL => {
  const url = parseUrl(rawUrl);
  if (!ALLOWED_SCHEMES.includes(url.protocol) || !allowedOrigins.includes(url.origin)) {
    throw new BlockedRequestError(
      `${url.origin} は許可された origin ではありません (許可: ${allowedOrigins.join(", ")})`,
    );
  }
  return url;
};

const parseOrigin = (raw: string, at: string): string => {
  const url = parseUrl(raw);
  if (!ALLOWED_SCHEMES.includes(url.protocol) || url.origin !== raw) {
    throw new ValidationError(
      `${at}: ${JSON.stringify(raw)} は http(s)://host:port 形式の origin である必要があります (パスや末尾スラッシュは不可)`,
    );
  }
  return url.origin;
};

export const parseTargetsConfig = (raw: unknown): TargetsConfig => {
  const obj = asObject(raw, "targets");
  const allowedOrigins = asStringArray(obj["allowedOrigins"], "targets.allowedOrigins").map((o, i) =>
    parseOrigin(o, `targets.allowedOrigins[${i}]`),
  );
  if (allowedOrigins.length === 0) throw new ValidationError("targets.allowedOrigins: 1 件以上必要です");
  const defaultTarget = parseOrigin(asString(obj["defaultTarget"], "targets.defaultTarget"), "targets.defaultTarget");
  if (!allowedOrigins.includes(defaultTarget)) {
    throw new ValidationError(`targets.defaultTarget: ${defaultTarget} が allowedOrigins に含まれていません`);
  }
  const deniedPaths = asStringArray(obj["deniedPaths"], "targets.deniedPaths");
  deniedPaths.forEach((p, i) => {
    if (!p.startsWith("/")) throw new ValidationError(`targets.deniedPaths[${i}]: "/" で始まる必要があります`);
  });
  return { defaultTarget, allowedOrigins, deniedPaths };
};

export const loadTargetsConfig = (path: string): TargetsConfig => {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (cause) {
    throw new UserError(`${path} を読めません`, { cause });
  }
  return parseTargetsConfig(parseJson(text, path));
};
