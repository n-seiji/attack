import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parse } from "yaml";
import type { VerifyResult } from "../verify/verify.ts";
import { buildTemplate } from "./nuclei.ts";

const verified: VerifyResult = {
  finding_id: "f1",
  status: "verified",
  request: { method: "GET", path: "/rest/products/search?q=%27", headers: { Accept: "application/json" } },
  finding: {
    title: "SQL injection: search",
    owasp_category: "A03:2021-Injection",
    request_id: "r3",
    severity: "high",
    matcher: { status: 500, body_contains: ["SQLITE_ERROR", "syntax error"] },
    rationale: "DB error is returned",
  },
};

const withRequest = (request: VerifyResult["request"]): VerifyResult => ({ ...verified, request });

describe("nuclei template export", () => {
  test("期待するフィールドを持つ template を作る", () => {
    const built = buildTemplate(verified);
    const t = parse(built.yaml);
    assert.equal(t.id, built.id);
    assert.match(t.id, /^probe-[0-9a-f]{12}$/);
    assert.equal(t.info.name, "SQL injection: search");
    assert.equal(t.info.author, "probe");
    assert.equal(t.info.severity, "high");
    assert.equal(t.info.description, "DB error is returned");
    assert.match(t.info.tags, /a03-2021-injection/);
    const http = t.http[0];
    assert.equal(http.method, "GET");
    assert.deepEqual(http.path, ["{{BaseURL}}/rest/products/search?q=%27"]);
    assert.deepEqual(http.headers, { Accept: "application/json" });
    assert.equal(http["matchers-condition"], "and");
    assert.deepEqual(http.matchers[0], { type: "status", status: [500] });
    assert.deepEqual(http.matchers[1], {
      type: "word",
      part: "body",
      words: ["SQLITE_ERROR", "syntax error"],
      condition: "and",
    });
  });

  test("同じ入力なら同じ id、title が違っても request と matcher が同じなら同じ id", () => {
    const renamed = { ...verified, finding: { ...verified.finding, title: "other", rationale: "x" } };
    assert.equal(buildTemplate(renamed).id, buildTemplate(verified).id);
    assert.equal(buildTemplate(verified).yaml, buildTemplate(verified).yaml);
  });

  test("ヘッダの並び順が違っても同じ id", () => {
    const a = withRequest({ method: "GET", path: "/x", headers: { B: "1", a: "2" } });
    const b = withRequest({ method: "GET", path: "/x", headers: { a: "2", B: "1" } });
    assert.equal(buildTemplate(a).id, buildTemplate(b).id);
  });

  test("request が違えば別の id", () => {
    assert.notEqual(buildTemplate(withRequest({ method: "GET", path: "/other" })).id, buildTemplate(verified).id);
  });

  test("status が無い matcher では status matcher を出さない", () => {
    const noStatus = { ...verified, finding: { ...verified.finding, matcher: { body_contains: ["SQLITE_ERROR"] } } };
    const t = parse(buildTemplate(noStatus).yaml);
    assert.deepEqual(t.http[0].matchers.map((m: { type: string }) => m.type), ["word"]);
  });

  test("verified でない finding は export できない", () => {
    assert.throws(() => buildTemplate({ ...verified, status: "rejected" }), /verified/);
  });

  const bypasses: Array<[string, VerifyResult]> = [
    ["別ホストへ抜ける path", withRequest({ method: "GET", path: "//evil.example/x" })],
    ["絶対 URL の path", withRequest({ method: "GET", path: "http://evil.example/x" })],
    ["先頭が / でない path", withRequest({ method: "GET", path: "x" })],
    ["Host ヘッダ", withRequest({ method: "GET", path: "/x", headers: { Host: "evil.example" } })],
    ["{{ を含む path", withRequest({ method: "GET", path: "/x?{{7*7}}" })],
    ["{{ を含む body", withRequest({ method: "POST", path: "/x", headers: { "Content-Type": "text/plain" }, body: "{{x}}" })],
    ["{{ を含むヘッダ名", withRequest({ method: "GET", path: "/x", headers: { "X-{{a}}": "1" } })],
    ["{{ を含むヘッダ値", withRequest({ method: "GET", path: "/x", headers: { A: "{{a}}" } })],
    [
      "{{ を含む matcher の word",
      { ...verified, finding: { ...verified.finding, matcher: { body_contains: ["{{abcd}}"] } } },
    ],
  ];
  for (const [name, result] of bypasses) {
    test(`export を拒否する: ${name}`, () => {
      assert.throws(() => buildTemplate(result));
    });
  }
});
