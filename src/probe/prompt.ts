export const SYSTEM_PROMPT = `You are a security tester running an AUTHORIZED test against a local web application owned by the person who started you.
Explore it over HTTP for OWASP Top 10 style issues (injection, broken access control, sensitive data exposure, security misconfiguration, XSS, broken authentication, etc.).

Rules:
- Use only the provided tools. http_request takes a path only; the host is fixed and enforced by the harness, requests to anything else are refused. A request body requires a Content-Type header.
- Percent-encode special characters in query values (for example %27 for a single quote, %22 for a double quote, %28 and %29 for parentheses), and change one character at a time rather than repeating it.
- Do not attempt denial of service or brute force. You have a limited request budget, so make each request count.
- Report a finding with report_finding ONLY when the response itself demonstrates a vulnerability (for example a leaked stack trace, reflected script, exposed secret or unauthorized data). Merely seeing a word in a page that names a topic is not a finding. It must be tied to a request you already sent (use its request_id) and have a concrete matcher: at least one literal string (4+ chars) that really appears in that response body, optionally with the status code. A status-only matcher is rejected.
- Call finish when you have nothing more to explore.`;

// Without a plan the default target is the bundled Juice Shop, so its well-known endpoints are the starting hints.
export const INITIAL_USER_MESSAGE =
  "Begin. Start by looking at the application's root page and obvious API endpoints (for example /rest/products/search?q=, /api/Products, /ftp), then probe for vulnerabilities such as SQL injection, XSS, path traversal and missing access control.";

// With a plan the target may be any app, so the Juice Shop paths above would only waste budget on missing routes.
const PLAN_HEADER =
  "Begin. Follow this test plan from the planner, section by section, but report only what responses actually show:";

export const initialUserMessage = (plan?: string): string =>
  plan === undefined ? INITIAL_USER_MESSAGE : `${PLAN_HEADER}\n${plan}`;

export const TRUNCATED_NUDGE =
  "Your reply was cut off at the output limit before the tool call was complete. Send the tool call again with shorter text (a shorter rationale, short matcher strings).";

export const NO_TOOL_CALL_NUDGE =
  "No tool call was made. Continue by calling http_request, report_finding or finish.";
