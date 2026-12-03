# Production runbook: safe startup, restricted database role, canonical lineage

**Nothing here has been run. Each phase needs its own explicit approval, and each ends in a state that can stay.**

| Phase | What changes | What does not | Back out by |
|---|---|---|---|
| A | The backend validates the schema at startup instead of altering it | database, login, features | previous build and `.env` |
| B | The backend connects as `flowtrium_app` instead of the superuser `postgres` | schema, data, features, `postgres` itself | previous `.env`, then drop the role |
| C | Canonical-lineage structure: new tables, columns, rules | business rows, features | `03-rollback-structure.sql`, while unused |
| D | Canonical workflow release and activation | | none after activation: forward only |

Phases A, B and C activate no canonical workflow. Users notice nothing except one short restart in A and one in B.

**Why this order.**
- A before B: the previous backend alters tables at every start, which the restricted role may not do. A works with today's schema and today's login.
- B before C: on the migrated schema the backend refuses to start as a superuser, because the history protection would mean nothing.
- C before D: the canonical backend needs C's tables. The phase A backend is tested on C's schema: it keeps serving while C is applied, restarts on it, and passes the whole design workflow suite there as the restricted role.
- The frontend is unchanged in A, B and C: no API changes. In D the backend goes first. The D release must state whether the current frontend works with it, with tests; until then D is not planned in detail.

Validation targets PostgreSQL 16.16 and 18.6. Run 47061512326 passed typecheck, build and every suite except one module-fixture failure on both versions: retention cleanup was called without its opt-in switch. This correction enables it only inside that disposable test and adds privilege/readiness regressions; its results must be accepted before release. Production: PostgreSQL 18.6, database `flowtrium`, login `postgres` (verified 2026-12-03).

The read-only `node dist/scripts/check-schema.js` command shares schema and role inspection with actual startup. It reports **Schema compatibility**, **Database-role authorization** and **Startup readiness** separately. Exit 0 permits validating startup; exit 1 means a refusal or failed inspection; exit 2 means development synchronization would run, so the command leaves readiness unverified and performs no DDL. A compatible schema with a superuser fails authorization after C, while the existing administrator is allowed during A before C. Bootstrap, jobs, credentials against live providers and traffic remain the separate CI/smoke-test gates below. Driver errors and connection objects are never printed by this command.

## 0. Session setup

Run in one shell on the server. Nothing in this block changes anything except the last two commands, which create private folders.

```bash
set -u
cd ~/floatrium/Flowtrium_Backend            # must match the next command's "exec cwd"
pm2 describe flowtrium-backend | grep -E 'exec cwd|script path|status|restarts'

BASELINE=0dc2dea2292159cfb49a80218893da1533c890d8
RELEASE=<approved full commit SHA>          # from the approval, never from memory
APP_ROLE=flowtrium_app                      # provisional; the preflight refuses a name that is taken
DB=flowtrium
PM2_APP=flowtrium-backend
PW_FILE=/root/.flowtrium_app.pw
KEEP=/root/flowtrium-cutover                # private: root only
SQL=/var/lib/postgresql/flowtrium-sql       # private: postgres only, because psql runs as postgres

as_admin() { sudo -u postgres psql -X -v ON_ERROR_STOP=1 -d "$DB" "$@"; }
keep()     { sudo sh -c "umask 077; cat > '$KEEP/$1'"; }
# The structure without owners and rights, plus every constraint by table. Two snapshots are compared, never edited.
snapshot() {
  sudo -u postgres pg_dump --schema-only --no-owner --no-privileges "$DB" | grep -vE '^\\(un)?restrict |^-- Dumped' | keep "schema-$1.sql"
  as_admin -At -c "SELECT conrelid::regclass || ' ' || contype || ' ' || conname FROM pg_constraint WHERE connamespace = 'public'::regnamespace ORDER BY 1" | keep "constraints-$1.txt"
}
compare()  { sudo diff "$KEEP/schema-$1.sql" "$KEEP/schema-$2.sql" && sudo diff "$KEEP/constraints-$1.txt" "$KEEP/constraints-$2.txt" && echo "IDENTICAL: $1 and $2"; }

sudo install -d -m 700 "$KEEP"
sudo install -d -m 700 -o postgres -g postgres "$SQL"
```

## Phase A: safe startup release

**A1. Baseline.** Stop on any difference.

```bash
git status --short                                   # expected: empty
test "$(git rev-parse HEAD)" = "$BASELINE" && echo "baseline ok"
git fetch origin
git merge-base --is-ancestor "$BASELINE" "$RELEASE" && echo "release builds on the baseline"
git diff --stat "$BASELINE" "$RELEASE" -- package-lock.json     # expected: empty, so node_modules stays
git diff --name-only "$BASELINE" "$RELEASE" -- src | grep -v __tests__
# expected exactly: src/app.ts, src/config/schema-startup.ts, src/scripts/check-schema.ts
```

**A2. Private backups.** All of it stays in the root-only folder.

```bash
sudo -u postgres pg_dump -Fc "$DB" | keep "flowtrium-before-A.dump"
sudo cat "$KEEP/flowtrium-before-A.dump" | pg_restore --list | tail -1     # must print an entry, not an error
keep env-before-A < .env
sudo cp -a dist "$KEEP/dist-before-A"
snapshot before-A
```

**A3. Where the settings come from.** `.env` never overrides a variable that PM2 already passes. Names only, and the two values that are not secret:

```bash
pm2 jlist | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{for(const p of JSON.parse(s)){const e={...p.pm2_env.env,...p.pm2_env};console.log(p.name,Object.keys(e).filter(k=>/^DB_/.test(k)),"NODE_ENV="+e.NODE_ENV,"DB_SCHEMA_MODE="+e.DB_SCHEMA_MODE)}})'
grep -nE '^(NODE_ENV|DB_SCHEMA_MODE)=' .env || echo "neither is in .env"
grep -cE '^DB_(HOST|PORT|NAME|USER|PASSWORD)=' .env
```

Stop if `flowtrium-backend` lists any `DB_` name from PM2, or if `NODE_ENV` is `development` or `test` anywhere. Both must be corrected at their source first.

**A4. Build, and ask before starting.** The running process is not affected.

```bash
git merge --ff-only "$RELEASE" && test "$(git rev-parse HEAD)" = "$RELEASE" && npm run build
DB_SCHEMA_MODE=validate node dist/scripts/check-schema.js
```

Expected: `PostgreSQL 18.6`, `login postgres (SUPERUSER)`, `Configured schema mode: validate`, `The schema fits this backend.` **On anything else do not restart**: each line names schema that the old startup would have created silently. Go back with A6.

**A5. Configure and restart once.**

```bash
grep -q '^DB_SCHEMA_MODE=' .env || printf '\nDB_SCHEMA_MODE=validate\n' >> .env
grep '^DB_SCHEMA_MODE=' .env                         # expected: one line, validate
pm2 restart "$PM2_APP"
sleep 10; pm2 logs "$PM2_APP" --lines 40 --nostream   # "Database schema validated (login postgres)", then "Server running on"
curl -s -o /dev/null -w '%{http_code}\n' "http://127.0.0.1:$(grep -E '^PORT=' .env | cut -d= -f2 | grep . || echo 4000)/api/no-such-route"   # 401 or 404
snapshot after-A
compare before-A after-A                             # expected: IDENTICAL. No start adds a redundant constraint any more.
```

The setting is belt and braces. Without it the build validates anyway, and `sync`, `force`, `alter` or a misspelling stop the start.

**A6. Back out.**

```bash
sudo cat "$KEEP/env-before-A" > .env
rm -r dist && sudo cp -a "$KEEP/dist-before-A" dist && sudo chown -R "$(id -u):$(id -g)" dist
git switch --detach "$BASELINE"
pm2 restart "$PM2_APP"
```

The old backend then alters the schema at its start again, as it always did, including new redundant constraints. Prefer correcting forward.

## Phase B: restricted application role

**B1. Read-only preflight.** Keep the output. Stop if it does not end with `preflight passed`.

```bash
sudo cp -r migrations/database-role migrations/canonical-lineage "$SQL/" && sudo chown -R postgres:postgres "$SQL"
as_admin -v app_role="$APP_ROLE" -f "$SQL/database-role/01-preflight.sql" 2>&1 | tee >(keep preflight-B.txt)
for other in $(sudo -u postgres psql -XAt -d postgres -c "SELECT datname FROM pg_database WHERE datallowconn AND datname NOT IN ('$DB')"); do
  echo "== $other"; sudo -u postgres psql -X -v ON_ERROR_STOP=1 -v app_role=public -d "$other" -f "$SQL/database-role/06-other-database.sql"
done
```

Read it as follows:

| Finding | Meaning |
|---|---|
| Rights for PUBLIC on Flowtrium tables, or default privileges | Stop. The grants in B4 refuse such a role too. |
| `public_may_create = t` | Stop. Removing it concerns every login and is a separate decision. |
| Tables not owned by `postgres` | Stop and explain them first. Ownership is not transferred. |
| A table without a manifest entry | Expected only for tables this backend does not use. |
| `everyone_may_connect = t` for other databases | Normal default. B3 closes it for this one role. |
| `isolation: ...` for another database | Something there is open to everyone. It is not changed for Flowtrium's sake: tell its owner. B3 keeps `flowtrium_app` out regardless. |

**B2. Create the role without a password, then set one.** The password is generated on the server, never displayed, never an argument of a program, and kept out of the PostgreSQL log. If pgaudit or another audit extension is installed, stop and settle its logging first.

```bash
sudo -u postgres pg_dumpall --globals-only | keep globals-before-B.sql     # contains password hashes: root only
as_admin -v app_role="$APP_ROLE" -f "$SQL/database-role/02-create-role.sql"
sudo sh -c "umask 077; openssl rand -hex 32 | tr -d '\n' > $PW_FILE"
sudo sh -c "{ echo \"SET log_statement = 'none'; SET log_min_duration_statement = -1; SET log_min_error_statement = 'panic'; SET pg_stat_statements.track = 'none';\"
              printf \"ALTER ROLE $APP_ROLE PASSWORD '%s';\\n\" \"\$(cat $PW_FILE)\"; } | sudo -u postgres psql -X -q -v ON_ERROR_STOP=1 -d $DB"
```

**B3. Connection rules (own approval: this edits `pg_hba.conf`).** PostgreSQL uses the first rule that matches. These lines go **above every other rule**, name only `flowtrium_app`, and therefore change nothing for any other login or database:

```text
# Flowtrium backend: its own database from this server, and nothing else.
host    flowtrium    flowtrium_app    127.0.0.1/32    scram-sha-256
host    flowtrium    flowtrium_app    ::1/128         scram-sha-256
host    all          flowtrium_app    all             reject
local   all          flowtrium_app                    reject
```

If `DB_HOST` is not this server, replace the two addresses by the backend's. Why rules and not `REVOKE CONNECT ... FROM PUBLIC`: that would change the other databases for everyone. Rules placed below a general `host all all` line have no effect; CI tests both positions.

```bash
HBA=$(sudo -u postgres psql -XAt -c 'SHOW hba_file')
sudo cat "$HBA" | keep pg_hba-before-B.conf
sudoedit "$HBA"                                       # insert the block at the top
sudo -u postgres psql -X -c "SELECT line_number, type, database, user_name, address, auth_method, error FROM pg_hba_file_rules ORDER BY line_number LIMIT 12"
# only when the four rules come first and no row has an error:
sudo -u postgres psql -X -c "SELECT pg_reload_conf()"  # no restart; existing sessions continue
```

Back out: restore the saved file (`sudo sh -c "cat $KEEP/pg_hba-before-B.conf > $HBA"`) and reload again.

**B4. Grants, verification, isolation.** The backend still runs as `postgres`.

```bash
as_admin -v app_role="$APP_ROLE" -f "$SQL/database-role/03-grants.sql"          # granted to flowtrium_app
as_admin -v app_role="$APP_ROLE" -f "$SQL/database-role/04-verify-role.sql"     # role flowtrium_app verified
try() { sudo sh -c "PGPASSWORD=\$(cat $PW_FILE) psql -X -h 127.0.0.1 -U $APP_ROLE -d '$1' -c 'SELECT current_user, current_database()'"; }
try "$DB"                                             # works
for other in postgres $(sudo -u postgres psql -XAt -d postgres -c "SELECT datname FROM pg_database WHERE datallowconn AND datname NOT IN ('$DB', 'postgres')"); do try "$other"; done
                                                      # every one: pg_hba.conf rejects connection
sudo cat "$PW_FILE" | ( read -r DB_PASSWORD || true; export DB_PASSWORD DB_USER="$APP_ROLE" DB_SCHEMA_MODE=validate; node dist/scripts/check-schema.js )
                                                      # login flowtrium_app, no (SUPERUSER), "The schema fits this backend."
```

**B5. Switch the backend.** Choose a quiet time. The connection pool belongs to the process, so one restart replaces all connections; requests fail for a few seconds.

```bash
keep env-before-B < .env
umask 077
{ grep -vE '^(DB_USER|DB_PASSWORD|DB_SCHEMA_MODE)=' .env; printf '\nDB_USER=%s\nDB_PASSWORD=' "$APP_ROLE"; sudo cat "$PW_FILE"; printf '\nDB_SCHEMA_MODE=validate\n'; } > .env.new
grep -cE '^(DB_USER|DB_PASSWORD|DB_SCHEMA_MODE)=.+' .env.new      # expected: 3
chmod --reference=.env .env.new && chown --reference=.env .env.new && mv .env.new .env
snapshot before-B
pm2 restart "$PM2_APP"
sleep 10; pm2 logs "$PM2_APP" --lines 60 --nostream                # "Database schema validated (login flowtrium_app)", "Server running on"
```

**B6. Verify.**

```bash
as_admin -c "SELECT usename, client_addr, COUNT(*) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND usename IS NOT NULL GROUP BY 1, 2"
                                                      # flowtrium_app only. Another login is another program: identify it.
curl -s -o /dev/null -w '%{http_code}\n' "http://127.0.0.1:$(grep -E '^PORT=' .env | cut -d= -f2 | grep . || echo 4000)/api/no-such-route"   # 401 or 404
pm2 describe "$PM2_APP" | grep -E 'status|restarts'    # online, restarts not climbing
snapshot after-B
compare before-B after-B                              # expected: IDENTICAL
pm2 logs "$PM2_APP" --lines 2000 --nostream | grep -iE 'permission denied|42501' || echo "nothing denied"
```

**B7. Smoke tests by a person**, in a test project with test accounts. The right column says what CI could not cover.

| Module | Do | Only testable here |
|---|---|---|
| Sign-in | Owner, Manager, Employee: sign in, refresh, sign out; reset a password | e-mail delivery |
| Projects and tasks | Create project, member, milestone, task, subtask; assign, comment, change status | |
| Design approvals | Upload, submit, request changes, submit again, approve; open the file | Drive copy appears within 5 minutes |
| Files, folders, export | Upload, new version, move, rename, delete; run an export | Drive storage |
| Notifications, calendar, search, reports, dashboard | Open each; mark a notification as read | |
| Attendance and devices | Check in and out; add and revoke a test device | real desktop agent |
| Administration | Department, holiday, schedule, template, role permissions (change and change back), invitation (send, cancel) | invitation e-mail |
| Google Drive, Chat, Calendar | Status page; list calendars; open Messages; send one test message | token refresh, real API |
| WorkZen and tracking | Status page, Tracking screen, one attendance event arriving | real webhook, token refresh |
| Live screens, if licensed | Link, start, view and stop one session with a consenting colleague | real ticket and stream |
| Licensing (Super Admin) | Open organisations, requests and the audit log | |
| Support | Nothing: its routes are not part of this backend | |

Delete the test project at the end. Repeat the last command of B6 after an hour and after a day, when the hourly and daily jobs have run.

**B8. A right is missing.** Sign: `permission denied` or `42501` in the log, and one feature failing.

1. Users blocked? Go back first (B9). It takes one restart.
2. Find the statement: `sudo grep -A2 'permission denied' /var/log/postgresql/postgresql-18-main.log | tail`.
3. Add exactly that right to `migrations/database-role/manifest.sql` with its reason, reviewed and tested like code.
4. Copy the folder to `$SQL` again and repeat `03-grants.sql` and `04-verify-role.sql`. The right works at once, without a restart.

Never `GRANT ALL`, never make the role an owner or a superuser.

**B9. Back out, before phase C.**

```bash
sudo cat "$KEEP/env-before-B" > .env && pm2 restart "$PM2_APP"       # back to postgres, still validating
as_admin -v app_role="$APP_ROLE" -f "$SQL/database-role/05-drop-role.sql"     # optional; refuses while the role is connected
```

Data written meanwhile is ordinary data and stays. The four connection rules are harmless without the role.

**B10. Close.** `sudo rm "$PW_FILE"` once everything is settled; `.env` holds the password. `$KEEP` holds the old `.env` and password hashes: delete it after the agreed retention. The `postgres` password, role and ownership are unchanged.

## Phase C: canonical-lineage structure

Only after B has run without a denied statement for the agreed time. Additive; no business row changes; the backend keeps running. `lock_timeout` is 5 seconds, so a busy moment makes it stop without effect: repeat.

```bash
test "$(sudo grep -c . "$KEEP/constraints-after-B.txt")" -gt 0 && echo "phase B evidence present"
sudo -u postgres pg_dump -Fc "$DB" | keep "flowtrium-before-C.dump"
snapshot before-C
for f in 00-roles.sql 01-structure.sql 04-operator-grants.sql; do as_admin -f "$SQL/canonical-lineage/$f" || break; done
as_admin -v app_role="$APP_ROLE" -f "$SQL/canonical-lineage/05-verify-boundary.sql"    # boundary verified for flowtrium_app
as_admin -v app_role="$APP_ROLE" -f "$SQL/database-role/04-verify-role.sql"            # still exactly the manifest
snapshot after-C
compare before-C after-C      # expected: only ADDED lines: 7 tables, 6 columns, their rules, keys, functions and triggers
pm2 restart "$PM2_APP"        # proves now, while going back is easy, that it starts on the new schema
```

If `01-structure.sql` stops in part A, C or D, the message names the index; its header explains how to continue. Part B is one transaction: all or nothing.

**Back out, while unused:** `pm2 stop "$PM2_APP"`, then `as_admin -f "$SQL/canonical-lineage/03-rollback-structure.sql"`, then `pm2 start "$PM2_APP"` and `snapshot rolled-back; compare before-C rolled-back`. It refuses as soon as an approval, decision, round, event, link, canonical reference or soft deletion exists. Going back to `postgres` after C requires this first, because the backend refuses a superuser on that schema.

## Phase D: canonical workflow and activation (not yet releasable)

Needs a backend and a frontend that do not exist yet. Fixed already, because the database enforces it:

1. The D backend's tables are added to the manifest with SELECT and INSERT at most on history, and granted before it starts.
2. Business writes are stopped for the activation window (announce it; it lasts minutes).
3. A named operator with a personal login reads the fingerprint, issues an approval and runs `02-reconcile.sql`. Never `postgres`.

What the **database** enforces during activation, whatever people do:

- an approval for exactly the reviewed state, used once, at most 72 hours old;
- exactly one non-superuser application login can write the workflow, apart from registered operators bound to active users and holding operator membership; that application login fails none of the role checks;
- no login other than that one and registered operators is connected to this database. Sessions of other databases do not matter, and no session is ever ended;
- all writes in the database wait while the reconciliation runs; anything inconsistent undoes the whole transaction, including the use of the approval.

What remains **procedure**, because no database can enforce it:

- who is made an operator, and that issuer and executor are different people if you want that;
- that nobody with the `postgres` password or root on the server interferes, before, during or after;
- announcing the window, and closing administrator sessions and backups. If one is open, the activation refuses: close it yourself and repeat with the same approval.

Writer enumeration checks column-level INSERT/UPDATE, table DELETE/TRUNCATE, inherited/PUBLIC rights, ownership, and every execution role reachable through SET ROLE, including NOLOGIN roles. NOINHERIT alone is not isolation; a membership with both INHERIT FALSE and SET FALSE supplies no such rights. Unregistered operator members are writers, not an exception. Callable user-defined SECURITY DEFINER functions are conservatively treated as potential indirect writers: the check cannot prove arbitrary bodies read-only. Review and restrict an unexpected function rather than weakening the boundary. Superuser/root authority remains the explicit procedural limit above.

**After activation: forward only.** Do not return to `postgres`, to an older backend, or to a dump taken before activation.

- The backend does not start or misbehaves: correct it forward. The history stays protected while it is stopped.
- A right is missing: B8.
- The password leaked: repeat the password part of B2, write `.env`, restart once.
- The data of the reconciliation is questioned: the quarantine table holds the removed rows verbatim, and decisions are superseded, never rewritten.

## What the role may do

`migrations/database-role/manifest.sql` is the complete list; everything else is denied.

Verification requires full-table coverage of expected rights and rejects unexpected effective column-level SELECT, INSERT or UPDATE, REFERENCES on any column, and column grant options. PUBLIC grants count too. Any application-role membership remains forbidden, with or without inheritance: SET ROLE must not provide an alternate authority. No grant has been added for this correction.

| Rights | Tables |
|---|---|
| SELECT, INSERT | 4: `admin_audit_logs`, `design_revision_subtasks`, `modules`, `permissions` |
| SELECT, INSERT, DELETE | 14, among them `task_activity_logs`, `task_integrations`, `activity_events`, `project_members`, `roles` |
| SELECT, INSERT, UPDATE | 8, among them `task_statuses`, `project_statuses`, `organization_approval_workflows` |
| SELECT, DELETE | `workzen_employee_mappings`; `support_tickets` and `support_ticket_messages` if they exist |
| SELECT, INSERT, UPDATE, DELETE | 36 tables of ordinary working data |
| none | all canonical-lineage tables, and every table nobody has reviewed |

Besides that: `CONNECT` and `TEMPORARY` on this database (Sequelize's `findOrCreate` uses a temporary function), `USAGE` on schema `public`, `USAGE` on the sequences behind the id columns it fills. No TRUNCATE, REFERENCES, TRIGGER or MAINTAIN, no grant option, no ownership, no membership, no default privileges.

Every later migration runs as `postgres`, adds its tables to the manifest in the same change, and is followed by `03-grants.sql` and `04-verify-role.sql` before the new backend starts.

## Known limits

- Whoever holds the `postgres` password or root on the server can bypass all of this. After phase B, use `postgres` for administration only.
- The application can still change and delete ordinary working data; that is its job. Only the canonical history is protected against it.
- `postgres` can still reach every database; that is unchanged and out of scope.
