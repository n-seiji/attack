import http from "node:http";
import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";

interface Session { user: string; complete: boolean }
export interface ScenarioLab {
  readonly origin: string;
  readonly env: Readonly<Record<string, string>>;
  readonly close: () => Promise<void>;
}
const secret = () => randomBytes(24).toString("hex");

export const startScenarioLab = async ({ port = 0 }: { port?: number } = {}): Promise<ScenarioLab> => {
  const password = secret();
  const control = secret();
  const users = ["a", "b", "c", "admin", "logout", "password", "disable", "mfa"];
  const initialTokens = Object.fromEntries(users.map((user) => [user, secret()]));
  const oauth = secret();
  const oauthFull = secret();
  const sessions = new Map<string, Session>();
  const disabled = new Set<string>();
  const passwords = new Map<string, string>();
  let oauthActive = true;
  let pressure = false;
  let samples = 0;
  const reset = () => {
    sessions.clear(); disabled.clear(); passwords.clear();
    for (const user of users) {
      passwords.set(user, password);
      sessions.set(initialTokens[user]!, { user, complete: true });
    }
    oauthActive = true; pressure = false; samples = 0;
  };
  reset();
  const invalidate = (user: string) => {
    for (const [token, session] of sessions) if (session.user === user) sessions.delete(token);
  };
  const server = http.createServer(async (req, res) => {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(body));
    };
    try {
      const path = new URL(req.url ?? "/", "http://localhost").pathname;
      const token = req.headers.authorization?.replace(/^Bearer /, "") ?? "";
      const session = sessions.get(token);
      if (path.startsWith("/lab/")) {
        if (req.method !== "POST" || token !== control) return reply(403, { error: "lab_control_required" });
        if (path === "/lab/reset") { reset(); return reply(200, { reset: true }); }
        if (path === "/lab/pressure") { pressure = true; return reply(200, { pressure: true }); }
        return reply(404, { error: "not_found" });
      }
      if (path === "/health" && req.method === "GET") {
        return reply(200, { cpu: pressure ? 95 : 15, memory: 20, samples, synthetic: true });
      }
      if (path === "/work" && req.method === "GET") { samples += 1; return reply(200, { result: "SYNTHETIC_WORK", samples }); }
      if (path === "/login" && req.method === "POST") {
        let raw = "";
        for await (const chunk of req) {
          raw += chunk;
          if (Buffer.byteLength(raw) > 4096) return reply(413, { error: "too_large" });
        }
        const body = JSON.parse(raw) as { user?: unknown; password?: unknown };
        if (typeof body.user !== "string" || typeof body.password !== "string" || !users.includes(body.user) || body.password !== passwords.get(body.user) || disabled.has(body.user)) {
          return reply(401, { error: "invalid_login" });
        }
        const issued = secret();
        sessions.set(issued, { user: body.user, complete: body.user !== "mfa" });
        return reply(200, { token: issued, stage: body.user === "mfa" ? "mfa_required" : "complete" });
      }
      if (path.startsWith("/oauth/")) {
        if ((token !== oauth || !oauthActive) && token !== oauthFull) return reply(401, { error: "invalid_token" });
        if (path === "/oauth/revoke" && req.method === "POST") { oauthActive = false; return reply(200, { revoked: true }); }
        if (req.method !== "GET") return reply(405, { error: "method" });
        if (path === "/oauth/repos/allowed") return reply(200, { marker: "OAUTH_ALLOWED_MARKER" });
        if (path === "/oauth/repos/other") return token === oauthFull ? reply(200, { marker: "OAUTH_OTHER_MARKER" }) : reply(403, { error: "scope_denied" });
        return reply(404, { error: "not_found" });
      }
      if (!session || disabled.has(session.user)) return reply(401, { error: "authentication_required" });
      if (req.method === "POST" && path === "/logout") { sessions.delete(token); return reply(200, { revoked: true }); }
      if (req.method === "POST" && path === "/password-change") {
        passwords.set(session.user, secret()); invalidate(session.user); return reply(200, { changed: true });
      }
      if (req.method === "POST" && path === "/disable") {
        disabled.add(session.user); invalidate(session.user); return reply(200, { disabled: true });
      }
      if (req.method !== "GET") return reply(405, { error: "method" });
      if (!session.complete) return reply(403, { error: "mfa_required" });
      if (path === "/admin") return session.user === "admin" ? reply(200, { marker: "ADMIN_MARKER" }) : reply(403, { error: "role_denied" });
      if (path.startsWith("/records/")) {
        const owner = path.slice("/records/".length);
        if (!users.includes(owner)) return reply(404, { error: "not_found" });
        if (owner !== session.user) return reply(403, { error: owner === "c" || session.user === "c" ? "tenant_denied" : "owner_denied" });
        return reply(200, { marker: `RECORD_${owner.toUpperCase()}_MARKER`, tenant: owner === "c" ? "two" : "one" });
      }
      return reply(404, { error: "not_found" });
    } catch { return reply(400, { error: "invalid_request" }); }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    env: { PASSWORD: password, LAB_CONTROL: control, OAUTH_TOKEN: oauth, OAUTH_FULL_TOKEN: oauthFull, TOKEN_A: initialTokens.a!, TOKEN_B: initialTokens.b!, TOKEN_C: initialTokens.c!, TOKEN_ADMIN: initialTokens.admin!, TOKEN_MFA: initialTokens.mfa! },
    close: () => new Promise<void>((resolve, reject) => {
      server.closeAllConnections();
      server.close((error) => error ? reject(error) : resolve());
    }),
  };
};

if (import.meta.main) {
  const lab = await startScenarioLab({ port: 3000 });
  const directory = mkdtempSync(join(tmpdir(), "attack-synthetic-lab-"));
  const envPath = join(directory, ".env");
  writeFileSync(envPath, Object.entries(lab.env).map(([key, value]) => `${key}=${value}`).join("\n") + "\n", { mode: 0o600 });
  console.log(`SYNTHETIC LAB: ${lab.origin}\n環境変数ファイル: ${envPath}\n実サービスの安全性を検証する環境ではありません。`);
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { void lab.close(); });
}
