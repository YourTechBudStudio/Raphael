# Runtime and access

## Server and clients

The backend owns canonical records and exposes operation-oriented HTTP APIs. Selectors and inputs belong in request bodies rather than separate path/query addressing schemes, except for binary file and preview reads (`GET` with query selectors) so native clients can download straight to disk. Read operations remain read-only regardless of transport.

One Raphael CLI has two roles: local server administration, including startup and AI provider login, and remote client operations against a configured endpoint. Server administration works on the backend machine's files and credentials; it is not exposed as remote administration.

Clients and extensions use the same core operations and validation. Extensions call the Raphael SDK internally without HTTP. The CLI provides ergonomic composition without becoming a separate source of business rules or a pluggable extension host.

## Access boundary

Each instance is a single-owner second brain with one configured API key granting full API access. Mobile, web, CLI, and agent clients use the same key; there are no user accounts, roles, or independently revocable client keys. Client setup supplies an endpoint and key. Rotation requires updating every client.

Keys travel in authorization headers, not in URLs. Current clients accept HTTP and HTTPS to any host; plaintext HTTP exposes the full-access key, so HTTPS is recommended rather than enforced. Key validation requires a nonempty value, with generated header-compatible secrets recommended. A missing or empty server API key fails closed. Global API access does not grant arbitrary database access or expose server-local administration and provider secrets.

AI provider authentication is separate from client access and delegates to Pi, as defined in [ADR 0006](../adrs/0006-ai-capability-ownership.md).

## Runtime direction

Use Express, embedded SQLite with FTS5, and Drizzle. SQLite avoids a separate database service and supports recursive hierarchy queries. Search weights title above description above body text. Writes are serialized; keep transactions short and external processing outside them. Stored file bytes live outside SQLite, on local disk by default or in a configured S3-compatible bucket.

Mobile hosts bundled TipTap through `react-native-webview` and uses Expo SQLite for unsent writing. Prototype validation does not replace production device and accessibility testing.
