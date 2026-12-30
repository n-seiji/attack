import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { parse } from "yaml";
import { startScenarioLab } from "./scenario-lab.ts";
import { parseEvidence, parseScenario } from "../src/scenario/schema.ts";
import { runScenario } from "../src/scenario/runner.ts";

test("合成labは所有者とMFA境界を強制し、独立したsessionを失効できる", async () => {
  const lab = await startScenarioLab();
  const get = (path: string, token?: string) => fetch(lab.origin + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  try {
    const invalid = await fetch(lab.origin + "/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"user":"unknown"}' });
    assert.equal(invalid.status, 401);
    assert.equal((await get("/records/a", lab.env.TOKEN_A)).status, 200);
    assert.equal((await get("/records/a", lab.env.TOKEN_B)).status, 403);
    assert.equal((await get("/records/a", lab.env.TOKEN_C)).status, 403);
    assert.equal((await get("/records/a")).status, 401);
    const login = await fetch(lab.origin + "/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ user: "mfa", password: lab.env.PASSWORD }) });
    const { token } = await login.json() as { token: string };
    assert.equal((await get("/records/mfa", token)).status, 403);
    assert.equal((await get("/records/mfa", lab.env.TOKEN_MFA)).status, 200);
    await fetch(lab.origin + "/logout", { method: "POST", headers: { Authorization: `Bearer ${lab.env.TOKEN_A}` } });
    assert.equal((await get("/records/a", lab.env.TOKEN_A)).status, 401);
    assert.equal((await get("/records/b", lab.env.TOKEN_B)).status, 200);
  } finally { await lab.close(); }
});

test("6つの合成シナリオを実HTTPで再実行でき、結果へ資格情報を保存しない", async () => {
  const directory = new URL("../scenarios/", import.meta.url);
  const files = readdirSync(directory).filter((file) => file.endsWith(".yaml")).sort();
  assert.equal(files.length, 6);
  for (const file of files) {
    const lab = await startScenarioLab();
    try {
      const scenario = parseScenario(parse(readFileSync(new URL(file, directory), "utf8")));
      const evidence = scenario.kind === "manual"
        ? parseEvidence(JSON.parse(readFileSync(new URL("s05-sample-evidence.json", directory), "utf8"))) : undefined;
      const result = await runScenario(scenario, {
        target: lab.origin, allowedOrigins: [lab.origin], deniedPaths: [], env: lab.env, intervalMs: 0,
        ...(evidence && { evidence }),
      });
      assert.equal(result.status, "passed", file);
      assert.ok(result.steps.every((step) => step.status === "passed"), file);
      assert.ok(result.cleanup.every((step) => step.status === "passed"), file);
      for (const secret of Object.values(lab.env)) assert.ok(!JSON.stringify(result).includes(secret), file);
      assert.equal(result.evidenceSource, scenario.kind === "manual" ? "sample" : "none");
    } finally { await lab.close(); }
  }
});
