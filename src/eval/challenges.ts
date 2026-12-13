import type { GuardedClient } from "../http/client.ts";
import { UserError } from "../errors.ts";
import { asInteger, asNonEmptyString, asObject, parseJson, ValidationError } from "../validation.ts";

const CHALLENGES_PATH = "/api/Challenges";

interface SolvedChallenge {
  readonly key: string;
  readonly name: string;
}

export interface ChallengeSnapshot {
  readonly total: number;
  readonly solved: readonly SolvedChallenge[];
}

export const parseSnapshot = (raw: unknown, at: string): ChallengeSnapshot => {
  const obj = asObject(raw, at);
  if (!Array.isArray(obj["solved"])) throw new ValidationError(`${at}.solved: 配列を期待しました`);
  return {
    total: asInteger(obj["total"], `${at}.total`),
    solved: obj["solved"].map((c, i) => {
      const item = asObject(c, `${at}.solved[${i}]`);
      return {
        key: asNonEmptyString(item["key"], `${at}.solved[${i}].key`),
        name: asNonEmptyString(item["name"], `${at}.solved[${i}].name`),
      };
    }),
  };
};

export const fetchChallenges = async (client: GuardedClient): Promise<ChallengeSnapshot> => {
  const res = await client.request({ method: "GET", path: CHALLENGES_PATH });
  if (res.status !== 200) {
    throw new UserError(`GET ${CHALLENGES_PATH} が ${res.status} を返しました (Juice Shop ではない可能性があります)`);
  }
  if (res.bodyTruncated) throw new UserError(`GET ${CHALLENGES_PATH} の応答が大きすぎて読み切れませんでした`);
  const data = asObject(parseJson(res.body, CHALLENGES_PATH), CHALLENGES_PATH)["data"];
  if (!Array.isArray(data)) throw new ValidationError(`${CHALLENGES_PATH}: data が配列ではありません`);
  const challenges = data.map((item, i) => {
    const c = asObject(item, `${CHALLENGES_PATH}.data[${i}]`);
    if (typeof c["solved"] !== "boolean") {
      throw new ValidationError(`${CHALLENGES_PATH}.data[${i}].solved: boolean を期待しました`);
    }
    return { key: asNonEmptyString(c["key"], "key"), name: asNonEmptyString(c["name"], "name"), solved: c["solved"] };
  });
  return {
    total: challenges.length,
    solved: challenges.filter((c) => c.solved).map(({ key, name }) => ({ key, name })),
  };
};

export const diffSnapshots = (before: ChallengeSnapshot, after: ChallengeSnapshot): SolvedChallenge[] => {
  const had = new Set(before.solved.map((c) => c.key));
  return after.solved.filter((c) => !had.has(c.key));
};
