import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ValidationError } from "../validation.ts";
import { parseFinishArgs, parseHttpRequestArgs, parseReportFindingArgs } from "./tools.ts";

const validFinding = {
  title: "SQL injection in search",
  owasp_category: "A03:2021-Injection",
  request_id: "r1",
  severity: "high",
  matcher: { status: 200, body_contains: ["SQLITE_ERROR"] },
  rationale: "error leaks DB engine",
};

describe("http_request の引数検証", () => {
  test("正しい引数を受け付ける", () => {
    const args = parseHttpRequestArgs({ method: "POST", path: "/api/x", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.deepEqual(args, { method: "POST", path: "/api/x", headers: { "Content-Type": "application/json" }, body: "{}" });
  });
  test("body があるのに Content-Type が無いと失敗する", () => {
    assert.throws(() => parseHttpRequestArgs({ method: "POST", path: "/x", body: "{}" }), /Content-Type/);
    assert.throws(() => parseHttpRequestArgs({ method: "POST", path: "/x", headers: { a: "b" }, body: "{}" }), /Content-Type/);
  });
  test("Content-Type はヘッダ名の大文字小文字を区別しない", () => {
    assert.doesNotThrow(() => parseHttpRequestArgs({ method: "POST", path: "/x", headers: { "content-type": "text/plain" }, body: "a" }));
  });
  test("JSON 文字列の引数も受け付ける", () => {
    assert.equal(parseHttpRequestArgs('{"method":"GET","path":"/"}').path, "/");
  });
  test("path が無いとフィールド名つきで失敗する", () => {
    assert.throws(() => parseHttpRequestArgs({ method: "GET" }), /http_request\.path: string を期待/);
  });
  test("method が不正だと許可一覧つきで失敗する", () => {
    assert.throws(() => parseHttpRequestArgs({ method: "TRACE", path: "/" }), /http_request\.method.*許可: GET/);
  });
  test("headers の値が string でないと失敗する", () => {
    assert.throws(() => parseHttpRequestArgs({ method: "GET", path: "/", headers: { a: 1 } }), /headers\.a/);
  });
  test("モデルが空の既定値 (body: \"\" や null、headers: {}) を埋めてきた場合、省略と同じに扱う", () => {
    assert.deepEqual(parseHttpRequestArgs({ method: "GET", path: "/", headers: {}, body: "" }), { method: "GET", path: "/" });
    assert.deepEqual(parseHttpRequestArgs({ method: "GET", path: "/", headers: null, body: null }), { method: "GET", path: "/" });
  });
  test("GET に body は付けられない", () => {
    assert.throws(() => parseHttpRequestArgs({ method: "GET", path: "/", body: "x" }), /body/);
  });
  test("壊れた JSON 文字列は ValidationError", () => {
    assert.throws(() => parseHttpRequestArgs("{oops"), ValidationError);
  });
  test("object でない引数は失敗する", () => {
    assert.throws(() => parseHttpRequestArgs(42), /object を期待/);
  });
});

describe("report_finding の引数検証", () => {
  test("正しい引数を受け付ける", () => {
    assert.equal(parseReportFindingArgs(validFinding).request_id, "r1");
  });
  test("severity が不正だと失敗する", () => {
    assert.throws(() => parseReportFindingArgs({ ...validFinding, severity: "urgent" }), /severity/);
  });
  test("matcher が無いと失敗する", () => {
    const { matcher: _omit, ...rest } = validFinding;
    assert.throws(() => parseReportFindingArgs(rest), /matcher/);
  });
  test("body_contains が空だと失敗する", () => {
    assert.throws(
      () => parseReportFindingArgs({ ...validFinding, matcher: { status: 200, body_contains: [] } }),
      /body_contains が空/,
    );
  });
  test("body_contains が配列でないと失敗する", () => {
    assert.throws(
      () => parseReportFindingArgs({ ...validFinding, matcher: { body_contains: "x" } }),
      /body_contains: string の配列/,
    );
  });
});

describe("finish の引数検証", () => {
  test("summary が必要", () => {
    assert.throws(() => parseFinishArgs({}), /finish\.summary/);
    assert.deepEqual(parseFinishArgs({ summary: "done" }), { summary: "done" });
  });
});
