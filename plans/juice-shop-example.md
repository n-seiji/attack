---
requests:
  - method: GET
    path: /
  - method: GET
    path: /rest/products/search?q=apple
  - method: GET
    path: /rest/products/search?q=apple%27
  - method: GET
    path: /api/Feedbacks
  - method: GET
    path: /api/Users
  - method: GET
    path: /ftp
  - method: GET
    path: /definitely-not-found
  - method: HEAD
    path: /ftp
---

# Test plan: OWASP Juice Shop (http://127.0.0.1:3000)

Scope: only paths on the target origin. No brute force, no flooding.
Budget is small, so go through the sections in order and move on after 3-4 requests per section.

## 1. Product search (injection)
- Endpoint: GET /rest/products/search?q=
- Hypothesis: the `q` parameter reaches a SQL query without proper parameterization (A03 Injection).
- Inputs to try: a normal keyword first for a baseline; then the keyword followed by a single quote character; then the keyword followed by a single closing parenthesis.
- Evidence that counts: a database error message or stack trace in the body (names of the SQL engine, the failing statement), or a clearly different response shape than the baseline. A bare 200 does not count.

## 2. Login (injection / authentication)
- Endpoint: POST /rest/user/login with a JSON body (`email`, `password`) and `Content-Type: application/json`.
- Hypothesis: the email field is concatenated into a query (A03), and error handling leaks details (A05).
- Inputs to try: a normal-looking but wrong credential pair for a baseline; a quote character in `email`; an empty body; a wrong content type.
- Evidence that counts: an SQL error text, a stack trace, or an authentication token returned for credentials that should not be valid. A plain 401 for a wrong password is expected behavior, not a finding.

## 3. Feedback and basket APIs (broken access control)
- Endpoints: GET /api/Feedbacks, GET /api/Products, GET /rest/basket/<id>, GET /api/Users.
- Hypothesis: data of other users is readable without authentication, or by changing an id (A01 Broken Access Control).
- Inputs to try: request each list endpoint with no credentials; request /rest/basket/ with a few different small ids; compare whether the responses differ by id.
- Evidence that counts: a response body containing another user's data (emails, basket contents, feedback authors) obtained without a valid session. A 401/403 is the correct behavior. A 500 on an unknown id is not an access control issue.

## 4. File exposure (/ftp)
- Endpoints: GET /ftp and files listed there.
- Hypothesis: a directory listing and backup / sensitive files are served publicly (A05 Security Misconfiguration).
- Inputs to try: open /ftp, read the listing, then request one or two listed files by their exact names; try a listed file with a disallowed extension to see how it is rejected.
- Evidence that counts: a listing page that names real files, or file contents (for example credentials, configuration, package metadata) in the response body.

## 5. Error handling (information disclosure)
- Endpoints: any path under /rest or /api that does not exist, and the endpoints above sent with a wrong method.
- Hypothesis: unhandled errors return stack traces or internal paths (A05).
- Inputs to try: a non-existent path, a wrong HTTP method on a known endpoint, malformed JSON in a POST body.
- Evidence that counts: a stack trace, internal file paths, or framework / version details in the body.

## Reporting rules
- Report only what a response body actually shows, with a literal string from that body as the matcher.
- Do not report a topic name or a challenge name that merely appears in a page.
