import { MIN_BODY_CONTAINS_LENGTH, SEVERITIES, type Severity } from "./constants.ts";
import {
  asInteger,
  asNonEmptyString,
  asObject,
  asOneOf,
  asString,
  asStringArray,
  optional,
} from "./validation.ts";

interface Matcher {
  readonly status?: number;
  readonly body_contains: readonly string[];
}

export interface Finding {
  readonly title: string;
  readonly owasp_category: string;
  readonly request_id: string;
  readonly severity: Severity;
  readonly matcher: Matcher;
  readonly rationale: string;
}

const parseMatcher = (raw: unknown, at: string): Matcher => {
  const obj = asObject(raw, at);
  const status = optional(obj, "status", (v) => asInteger(v, `${at}.status`));
  const body_contains = asStringArray(obj["body_contains"], `${at}.body_contains`);
  return status === undefined ? { body_contains } : { status, body_contains };
};

/** Shape-only parse (used for trace files too, where hand-edited findings must still reach verify). */
export const parseFinding = (raw: unknown, at: string): Finding => {
  const obj = asObject(raw, at);
  return {
    title: asNonEmptyString(obj["title"], `${at}.title`),
    owasp_category: asNonEmptyString(obj["owasp_category"], `${at}.owasp_category`),
    request_id: asNonEmptyString(obj["request_id"], `${at}.request_id`),
    severity: asOneOf(obj["severity"], SEVERITIES, `${at}.severity`),
    matcher: parseMatcher(obj["matcher"], `${at}.matcher`),
    rationale: asString(obj["rationale"], `${at}.rationale`),
  };
};

/** Returns why a matcher is too weak to prove anything, or null when acceptable. */
export const matcherProblem = (matcher: Matcher): string | null => {
  if (matcher.body_contains.length === 0) {
    return "body_contains が空です (status だけの matcher は何も証明しないため不可)";
  }
  const weak = matcher.body_contains.find((s) => s.trim().length < MIN_BODY_CONTAINS_LENGTH);
  if (weak !== undefined) {
    return `body_contains の ${JSON.stringify(weak)} は短すぎます (${MIN_BODY_CONTAINS_LENGTH} 文字以上)`;
  }
  return null;
};
