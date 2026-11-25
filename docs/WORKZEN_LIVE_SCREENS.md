# WorkZen live screens (Flowtrium backend)

Lets a Flowtrium Owner watch an employee's live screen through WorkZen. WorkZen stays the authority for access, monitoring policy, employee eligibility and audit. Flowtrium decides who may *ask*, keeps the identity link and the session records, and passes WorkZen's answers through.

Contract source: WorkZen `feature/flowtrium-live-screens` @ `1e8df3a` (adds the link lease; earlier `5007799`), `backend/docs/INTEGRATION_LIVE_SCREENS.md`.
Status: implemented on branch `feature/workzen-live-screens`. Not deployed. Verified only by CI once the branch is pushed. The frontend is not part of this change.

## Switches and environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `WORKZEN_LIVE_SCREENS_ENABLED` | off | Exactly `true` turns the feature on. Anything else, including unset, is off. Read on every request. Off means every route answers 404 and the maintenance job withdraws all open links and stops all sessions. |
| `WORKZEN_LIVE_SCREENS_REVALIDATE_SECONDS` | 10 | How often every link and session is re-checked. Allowed 2 to 15, larger values are clamped to 15. |
| existing `WORKZEN_*` variables | | Unchanged. `WORKZEN_OAUTH_SCOPES` is **not** changed by this feature and must not include `screens:live` unless an operator decides so. |
| existing `WORKZEN_TRACKING_GLOBAL_ENABLED` | on | Unchanged. Live screens follow the same Tracking rule. |

## Access rules

Every route runs `authenticate` (role and status re-read from the database), `authorize(OWNER)`, the feature switch, then `requireTrackingAccess` (WORKZEN licence AND the Tracking rule). The organization and the Owner always come from the session. The only request values used are a Flowtrium employee id and a session id, and each is checked against that organization and Owner before WorkZen is called.

## API (mounted at `/organization/workzen/live-screens`)

All responses use Flowtrium's envelope `{ success, message, data }`; errors are `{ success: false, code, message }`. Bodies are JSON.

| Method and path | Body | Result `data` |
| --- | --- | --- |
| `GET /status` | | `{ enabled, configured, connected, scopeGranted, link: { state, linkedAt, requestExpiresAt } }` |
| `POST /authorize` | | `{ authorizationUrl }`: explicit Owner-started request to add `screens:live` to the WorkZen connection. Nothing changes until a WorkZen owner approves it on WorkZen. |
| `GET /link` | | `{ link }` with `state` `NOT_LINKED`, `PENDING`, `ACTIVE` or `REVOKING` |
| `POST /link` | | 201 `{ approvalUrl, expiresAt }`. Open `approvalUrl` untouched in a browser (it carries a one-time secret in its fragment). |
| `POST /link/complete` | | `{ link }`. Call after the WorkZen owner approved. `409 LINK_PENDING_APPROVAL` leaves the request open. |
| `DELETE /link` | | `{ link }` (the Owner withdraws the link; ends their sessions) |
| `GET /employees` | | `{ items: [{ employeeId, displayName, availability }] }`, availability one of `AVAILABLE`, `NOT_TRACKING`, `MONITORING_DISABLED`, `AGENT_OFFLINE`, `APP_UPDATE_REQUIRED` |
| `POST /sessions` | `{ employeeId: <integer> }` | 201 `{ session }` |
| `GET /sessions/:sessionId` | | `{ session }` |
| `POST /sessions/:sessionId/ticket` | | 201 `{ ticket, expiresAt, websocketUrl }` |
| `POST /sessions/:sessionId/stop` | | `{ session }` (`ENDED`, or `STOPPING` while WorkZen has not yet confirmed) |

`session` = `{ id, status: ACTIVE | STOPPING | ENDED, employee: { id, name }, startedAt, expiresAt, endedAt, endReason, indicatorConfirmed }`.

The browser then opens `websocketUrl` (WorkZen's relay) and sends `{"type":"authenticate","ticket":"…"}` first. Tickets are single use (about 60 s), so a reconnect needs a new ticket. Ticket and approval responses are `Cache-Control: no-store`.

**A ticket is requested only when** the session is this Owner's and ACTIVE, the link is ACTIVE (not withdrawing), and WorkZen itself reports the employee's indicator as confirmed. Otherwise: `409 INDICATOR_NOT_CONFIRMED` (WorkZen's ticket endpoint is not even called).

### Error codes the frontend can show

`LIVE_SCREENS_DISABLED` (404, flag off), `WORKZEN_NOT_CONNECTED`, `SCOPE_MISSING`, `LINK_REQUIRED`, `LINK_LAPSED` (409, temporary: WorkZen is waiting for the next lease renewal, retry in a few seconds), `ALREADY_LINKED`, `LINK_PENDING_APPROVAL`, `LINK_EXPIRED`, `LINK_FAILED`, `REVOCATION_PENDING`, `WORKZEN_OWNER_REQUIRED`, `WORKZEN_OWNER_ALREADY_LINKED`, `MONITORING_POLICY_DISABLED`, `POLICY_FORBIDS_VIEWING`, `EMPLOYEE_MONITORING_DISABLED`, `EMPLOYEE_ACKNOWLEDGEMENT_REQUIRED`, `EMPLOYEE_NOT_AVAILABLE`, `EMPLOYEE_APP_OFFLINE`, `EMPLOYEE_APP_OUTDATED`, `EMPLOYEE_NOT_TRACKING`, `SESSION_IN_USE`, `SESSION_NOT_FOUND`, `SESSION_ENDED`, `SESSION_STOPPING`, `INDICATOR_NOT_CONFIRMED`, `INVALID_REQUEST`, `RATE_LIMITED`, `WORKZEN_LIVE_DISABLED`, `WORKZEN_UNAVAILABLE`, `WORKZEN_ERROR`. Each has a fixed message. WorkZen's own message text is never forwarded. Flowtrium's existing `403 FEATURE_LOCKED` (no licence or Tracking access) and `401` also apply.

## Identity link

1. `POST /link`: Flowtrium creates a PKCE pair, stores the verifier **encrypted** (`WORKZEN_ENCRYPTION_KEY`), and asks WorkZen for a request with `externalUserId` = the authenticated Owner's immutable Flowtrium user id, the Owner's name and email as a label, and the organization name. The approval URL is returned exactly as WorkZen sent it.
2. A WorkZen **owner** signs in on WorkZen and approves; WorkZen shows the Flowtrium organization and the exact Flowtrium account.
3. `POST /link/complete`: Flowtrium sends the verifier. On success the row becomes ACTIVE and the verifier is deleted. Requests expire after 10 minutes (the verifier is deleted then too).

Nothing about the Owner is taken from the browser. One open link per Owner and connection (database-enforced).

## Revocation and continuity

A maintenance job runs every `WORKZEN_LIVE_SCREENS_REVALIDATE_SECONDS` (default 10, maximum 15), with no request needed, even while the feature is off. Each pass re-checks every ACTIVE link against Flowtrium's own state and withdraws it, with a fixed reason, when:

| Reason | Cause |
| --- | --- |
| `OWNER_ROLE_LOST` | the user is no longer an Owner |
| `OWNER_DEACTIVATED` | user or organization deactivated or scheduled for deletion |
| `TRACKING_ENTITLEMENT_LOST` | WORKZEN licence or Tracking access removed |
| `WORKZEN_DISCONNECTED`, `CONNECTION_REPLACED`, `SCOPE_REMOVED` | the connection ended, was replaced, or lost `screens:live` |
| `FEATURE_DISABLED` | the flag is not `true` |
| `REVOKED_AT_WORKZEN` | WorkZen no longer knows the link (checked about every 60 s) |
| `OWNER_UNLINKED` | the Owner withdrew it |

Disconnecting WorkZen withdraws links and stops sessions **first**, while the credentials still work, and only then revokes the tokens.

Sessions are also stopped when they expire or when the employee's active status or ACTIVE WorkZen mapping is lost.

**Withdrawal is local first, then delivered.** The link becomes `REVOKING` and its sessions `STOPPING` in one transaction, so Flowtrium stops issuing tickets and sessions at once. Then `DELETE` on the link (which makes WorkZen end the Owner's sessions) is sent to WorkZen. If WorkZen cannot be reached, the rows stay and the job retries with backoff 1, 2, 4, 8, 16 s, capped at 30 s, until WorkZen accepts it.

When WorkZen accepts the withdrawal synchronously, the link is already `REVOKED` and its sessions `ENDED` when the request returns HTTP 200. Further ticket requests receive `409 LINK_REQUIRED`; `REVOCATION_PENDING` applies while delivery is still pending.

### Exposure bounds (already-open browser-to-WorkZen streams)

The stream goes from the browser straight to WorkZen, so only WorkZen can end it. Two things make that bounded:

1. **Withdrawal and stop** (above): Flowtrium detects a revocation within one interval (default 10 s, hard maximum 15 s), withdraws locally at once, and delivers it to WorkZen, which ends the Owner's sessions.
2. **The link lease** (WorkZen `SCREEN_LIVE_LINK_LEASE_SECONDS`, default 45 s). On every maintenance pass Flowtrium renews the lease of each link that is still allowed (`POST …/viewer-links/users/:id/renew`). The renewal doubles as the check that WorkZen still knows the link: a refusal (`VIEWER_LINK_REQUIRED`, `VIEWER_LINK_OWNER_REQUIRED`) means the link is gone and is withdrawn here too (`REVOKED_AT_WORKZEN`). If Flowtrium **cannot** reach WorkZen, crashes, or stops renewing for any reason, WorkZen ends every session of the link by itself when the lease lapses, so a stream can outlive Flowtrium by at most **the lease plus one WorkZen check interval (default 45 + 10 = 55 s)**, not the 15-minute session lifetime. A transient renewal failure never withdraws the link; one successful renewal after an outage restores it (`LINK_LAPSED` while waiting).

Renewal requires every open session on the link, including pending stops, to pass its current eligibility and mapping checks. A mapping API failure withholds renewal even if the renewal endpoint is healthy. Thus a prolonged mapping outage ends remote viewing through lease expiry, including when a failed stop left the local session `STOPPING`. Short outages leave the link intact, and recovery can renew the link without resurrecting ended sessions. A queued stop remains pending until WorkZen accepts it or link withdrawal ends all its sessions.

Source review of WorkZen `1e8df3a`: `screenLive.service.ts::evaluateIntegrationSessionAuthorization` checks the viewer link, lease, connection, owner and policy, but does not recheck employee mappings. Its stream verification window therefore cannot substitute for Flowtrium's mapping checks before renewal. The lease bound above still includes WorkZen's check interval and evaluation time.

The frontend should additionally close its socket when the session status stops being ACTIVE; that is a courtesy, not the enforcement.

## Employees

`GET /employees` and `POST /sessions` only ever name a Flowtrium user who is in the caller's organization, ACTIVE, and has an **ACTIVE WorkZen mapping** on the current connection. WorkZen is the mapping authority; the local mapping table is not consulted. `externalEmployeeId` sent to WorkZen is the exact canonical Flowtrium user id, as in the existing attendance integration. A mapping API HTTP 500 returns HTTP 502 `WORKZEN_UNAVAILABLE`, with no employee data, and prevents session creation.

Pagination was checked against WorkZen `feature/flowtrium-live-screens` @ `1e8df3a`: `integration.routes.ts` authenticates the connection, `integration.attendance.controller.ts::listEmployees` returns `listMappedEmployees` directly, and `integration.employee.service.ts` calls `utils/pagination.ts::paginate`. The response is `{ data: [...], meta: { page, limit, total, totalPages } }`, where `totalPages` is `0` for an empty result and otherwise `Math.ceil(total / limit)`. Page size is 1–100 (default 20); the optional `externalEmployeeId` filter matches exactly. Both connection and organization scope are applied at WorkZen.

## Data and migration

`migrations/add-workzen-live-screens.sql` (idempotent, additive, no foreign keys, like the other WorkZen tables):

- `workzen_viewer_links`: link state, encrypted PKCE verifier (cleared after use), revocation queue fields. Partial unique index: one open (PENDING, ACTIVE, REVOKING) link per Owner and connection.
- `workzen_live_sessions`: Flowtrium's record of each session (organization, connection, link, Owner, employee, WorkZen session id, state, stop queue fields). Unique per connection and WorkZen session id.

Run it **before** starting a backend that contains this change; otherwise `sequelize.sync()` creates the tables without the constraints. Organization purge and user deletion remove these rows (`services/deletion.service.ts`). Rollback (flag off first): drop `workzen_live_sessions`, then `workzen_viewer_links`.

## What is logged and stored

Never logged: tokens, PKCE verifiers, viewer tickets, approval URLs, WorkZen message text. Never stored: tickets. The verifier is stored encrypted and removed once used or expired. Log lines carry fixed reason codes and WorkZen request ids only.

## Verification

- `src/__tests__/workzen-live-contract.test.ts`: pure. Exact request and response shapes, retry policy (no retry for link request, completion, start, ticket; retry for withdrawal and stop), flag and interval parsing, error mapping table.
- `src/__tests__/workzen-live.db.test.ts`: opt-in (`WORKZEN_LIVE_DB_TESTS=1`, local PostgreSQL). Real routes, services and models against a disposable database, WorkZen replaced by a fake that enforces the contract. Covers access, scope, linking, employees, sessions, tickets, error mapping, every revocation path, delivery retry and the timer job.
- `.github/workflows/live-screens-ci.yml` runs typecheck, build, the whole Jest suite, the migration (twice) and the database suite.
