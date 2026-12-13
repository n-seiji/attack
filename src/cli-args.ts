import { parseArgs, type ParseArgsOptionsConfig } from "node:util";
import { errorMessage, UserError } from "./errors.ts";
import { ValidationError } from "./validation.ts";

export const parseFlags = <T extends ParseArgsOptionsConfig>(argv: string[], options: T) => {
  try {
    return parseArgs({ args: argv, options, allowPositionals: false, strict: true }).values;
  } catch (cause) {
    throw new UserError(`オプションが不正です: ${errorMessage(cause)}`, { cause });
  }
};

export const numberFlag = (
  raw: string | undefined,
  name: string,
  fallback: number,
  opts: { integer?: boolean; min?: number } = {},
): number => {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  const min = opts.min ?? 0;
  if (raw.trim() === "" || !Number.isFinite(n) || (opts.integer && !Number.isInteger(n)) || n < min) {
    throw new ValidationError(
      `--${name}: ${min} 以上の${opts.integer ? "整数" : "数値"}を指定してください (指定値: ${JSON.stringify(raw)})`,
    );
  }
  return n;
};
