import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { startServer } from "../testing/server.ts";

const cli = resolve("src/cli.ts");

test("scenario --helpはOllamaや設定なしで使用方法を表示する", () => {
  const output = execFileSync(process.execPath, [cli, "scenario", "--help"], { encoding: "utf8", cwd: tmpdir() });
  assert.match(output, /--plan/);
  assert.match(output, /--evidence/);
});

test("不正なYAMLやフラグの値をCLIエラーへ漏らさない", () => {
  const dir = mkdtempSync(join(tmpdir(), "scenario-cli-"));
  const plan = join(dir, "plan.yaml");
  writeFileSync(plan, 'password: [private-password\n');
  for (const args of [["--plan", plan], ["--unknown", "private-password"]]) {
    const result = spawnSync(process.execPath, [cli, "scenario", ...args], { encoding: "utf8", cwd: dir });
    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.stdout + result.stderr, /private-password|SyntaxError|stack|原因/);
    assert.match(result.stderr, /scenario_error/);
  }
});

test("実CLIがローカルHTTPを検査し秘密値を保存せずprivateな成果物を作る", async () => {
  const secret = "sentinel-cli-secret";
  const app = await startServer((req, res) => {
    assert.equal(req.headers.authorization, `Bearer ${secret}`);
    res.end(secret);
  });
  const dir = mkdtempSync(join(tmpdir(), "scenario-cli-http-"));
  writeFileSync(join(dir, "targets.json"), JSON.stringify({ defaultTarget: app.origin, allowedOrigins: [app.origin], deniedPaths: [] }));
  writeFileSync(join(dir, "plan.yaml"), JSON.stringify({ name: "cli", steps: [
    { id: "read", request: { method: "GET", path: "/", headers: { Authorization: "Bearer ${TEST_SECRET}" } }, expect: { statuses: [200], contains: "${TEST_SECRET}" } },
  ] }));
  try {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, [cli, "scenario", "--plan", "plan.yaml"], { cwd: dir, env: { ...process.env, TEST_SECRET: secret }, encoding: "utf8" });
    assert.match(stdout, /passed/);
    assert.equal(stderr, "");
    const run = join(dir, "runs", readdirSync(join(dir, "runs"))[0]!);
    assert.equal(statSync(run).mode & 0o777, 0o700);
    assert.deepEqual(readdirSync(run).sort(), ["report.md", "scenario.json"]);
    for (const file of readdirSync(run)) {
      assert.equal(statSync(join(run, file)).mode & 0o777, 0o600);
      assert.doesNotMatch(readFileSync(join(run, file), "utf8"), /sentinel-cli-secret|Bearer/);
    }
  } finally { await app.close(); }
});
