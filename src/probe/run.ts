import { numberFlag, parseFlags } from "../cli-args.ts";
import { DEFAULTS } from "../constants.ts";
import { createGuardedClient } from "../http/client.ts";
import { assertAllowedOrigin, loadTargetsConfig } from "../http/targets.ts";
import { out } from "../output.ts";
import { newRunDir } from "../runs.ts";
import { runAgent } from "./agent.ts";
import { createOllama, createOllamaChat, getModelDigest, type ModelConfig } from "./ollama.ts";
import { loadPlan } from "./plan.ts";
import { createTraceWriter } from "./trace.ts";

export const runProbe = async (argv: string[]): Promise<void> => {
  const f = parseFlags(argv, {
    target: { type: "string" },
    model: { type: "string" },
    seed: { type: "string" },
    "max-requests": { type: "string" },
    "run-timeout-sec": { type: "string" },
    plan: { type: "string" },
  });
  const plan = f.plan === undefined ? undefined : loadPlan(f.plan);
  const targets = loadTargetsConfig(DEFAULTS.targetsPath);
  const target = assertAllowedOrigin(targets.allowedOrigins, f.target ?? targets.defaultTarget).origin;
  const model: ModelConfig = {
    model: f.model ?? DEFAULTS.model,
    host: DEFAULTS.ollamaHost,
    temperature: DEFAULTS.temperature,
    seed: numberFlag(f.seed, "seed", DEFAULTS.seed, { integer: true }),
    numCtx: DEFAULTS.numCtx,
    numPredict: DEFAULTS.numPredict,
  };
  const limits = {
    maxRequests: numberFlag(f["max-requests"], "max-requests", DEFAULTS.maxRequests, { integer: true }),
    requestTimeoutMs: DEFAULTS.requestTimeoutMs,
    maxResponseBytes: DEFAULTS.maxResponseBytes,
  };
  const runTimeoutMs = numberFlag(f["run-timeout-sec"], "run-timeout-sec", DEFAULTS.runTimeoutMs / 1000, { min: 1 }) * 1000;

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(new Error("run timeout")), runTimeoutMs);
  try {
    const ollama = createOllama(model.host, abort.signal);
    const digest = await getModelDigest(ollama, model, abort.signal);
    const runDir = newRunDir(DEFAULTS.runsDir);
    const trace = createTraceWriter(runDir);
    trace.write("run_start", {
      target,
      allowed_origins: targets.allowedOrigins,
      denied_paths: targets.deniedPaths,
      model: { ...model, digest },
      limits: {
        ...limits,
        runTimeoutMs,
        maxTurns: DEFAULTS.maxTurns,
        llmBodyBytes: DEFAULTS.llmBodyBytes,
        traceBodyBytes: DEFAULTS.traceBodyBytes,
      },
      plan: plan ?? null,
      node: process.version,
    });
    out(`run: ${runDir}\ntarget: ${target}\nmodel: ${model.model} (${digest.slice(0, 12)})${plan ? `\nplan: ${plan.path} (${plan.sha256.slice(0, 12)})` : ""}`);

    const client = createGuardedClient({
      target,
      allowedOrigins: targets.allowedOrigins,
      deniedPaths: targets.deniedPaths,
      limits,
      signal: abort.signal,
    });
    const result = await runAgent({
      chat: createOllamaChat(ollama, model, abort.signal),
      client,
      trace,
      signal: abort.signal,
      ...(plan && { plan: plan.text, requiredRequests: plan.requests }),
      limits: { maxTurns: DEFAULTS.maxTurns, llmBodyBytes: DEFAULTS.llmBodyBytes, traceBodyBytes: DEFAULTS.traceBodyBytes },
    });
    out(`停止理由: ${result.stopReason}${result.error ? ` (${result.error})` : ""}\nリクエスト数: ${result.requestsUsed}\n報告された finding: ${result.findings.length} 件`);
    result.findings.forEach((x, i) => out(`  f${i + 1}: [${x.severity}] ${x.title} (${x.owasp_category})`));
    out(`次: npm run verify -- --run ${runDir}`);
  } finally {
    clearTimeout(timer);
  }
};
