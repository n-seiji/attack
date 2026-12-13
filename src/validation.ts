import { errorMessage, UserError } from "./errors.ts";

export class ValidationError extends UserError {}

export type JsonObject = Record<string, unknown>;

const describe = (value: unknown): string => {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
};

export const asObject = (value: unknown, at: string): JsonObject => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ValidationError(`${at}: object を期待しましたが ${describe(value)} でした`);
  }
  return value as JsonObject;
};

export const asString = (value: unknown, at: string): string => {
  if (typeof value !== "string") {
    throw new ValidationError(`${at}: string を期待しましたが ${describe(value)} でした`);
  }
  return value;
};

export const asNonEmptyString = (value: unknown, at: string): string => {
  const s = asString(value, at);
  if (s.trim() === "") throw new ValidationError(`${at}: 空文字は指定できません`);
  return s;
};

export const asInteger = (value: unknown, at: string): number => {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new ValidationError(`${at}: 整数を期待しましたが ${describe(value)} でした`);
  }
  return value;
};

export const asStringArray = (value: unknown, at: string): readonly string[] => {
  if (!Array.isArray(value)) {
    throw new ValidationError(`${at}: string の配列を期待しましたが ${describe(value)} でした`);
  }
  return value.map((item, i) => asString(item, `${at}[${i}]`));
};

export const asStringRecord = (value: unknown, at: string): Readonly<Record<string, string>> => {
  const obj = asObject(value, at);
  return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, asString(v, `${at}.${k}`)]));
};

export const asOneOf = <T extends string>(value: unknown, allowed: readonly T[], at: string): T => {
  const s = asString(value, at);
  const found = allowed.find((a) => a === s);
  if (found === undefined) {
    throw new ValidationError(`${at}: ${JSON.stringify(s)} は不正です (許可: ${allowed.join(", ")})`);
  }
  return found;
};

export const optional = <T>(obj: JsonObject, key: string, parse: (v: unknown) => T): T | undefined =>
  obj[key] === undefined ? undefined : parse(obj[key]);

// Parses JSON text from an untrusted source (file, LLM string arguments) with a labelled error.
export const parseJson = (text: string, at: string): unknown => {
  try {
    return JSON.parse(text);
  } catch (cause) {
    throw new ValidationError(`${at}: JSON として解釈できません (${errorMessage(cause)})`, { cause });
  }
};
