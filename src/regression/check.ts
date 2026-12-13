import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { DEFAULTS, REGRESSION_RESULTS_PATH } from "../constants.ts";
import { UserError } from "../errors.ts";
import { out } from "../output.ts";
import { asNonEmptyString, asObject, parseJson } from "../validation.ts";

export const readTemplateIds = (dir: string): string[] => {
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".yaml")).sort() : [];
  if (files.length === 0) throw new UserError(`${dir}/ に template がありません。先に export してください`);
  return files.map((f) => asNonEmptyString(asObject(parse(readFileSync(join(dir, f), "utf8")), f)["id"], `${f}.id`));
};

export const findMissingTemplates = (templateIds: readonly string[], resultsText: string): string[] => {
  const matched = new Set<string>();
  resultsText.split("\n").forEach((line, i) => {
    if (line.trim() === "") return;
    const at = `results.jsonl:${i + 1}`;
    matched.add(asNonEmptyString(asObject(parseJson(line, at), at)["template-id"], `${at}.template-id`));
  });
  return templateIds.filter((id) => !matched.has(id));
};

export const runRegressionCheck = (): void => {
  const ids = readTemplateIds(DEFAULTS.findingsDir);
  // nuclei writes no file when nothing matched, which is a total failure rather than an error.
  const results = existsSync(REGRESSION_RESULTS_PATH) ? readFileSync(REGRESSION_RESULTS_PATH, "utf8") : "";
  const missing = findMissingTemplates(ids, results);
  if (missing.length > 0) {
    throw new UserError(`regression 失敗: ${ids.length} 件中 ${missing.length} 件が一致しませんでした\n${missing.map((id) => `  - ${id}`).join("\n")}`);
  }
  out(`regression OK: ${ids.length} 件すべて一致`);
};
