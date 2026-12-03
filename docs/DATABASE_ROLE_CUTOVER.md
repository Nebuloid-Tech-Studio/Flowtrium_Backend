# Database role cutover

Moves the production backend from the `postgres` superuser to a restricted login. **Nothing here has been run. Each phase needs its own explicit approval.**

It affects one database (`flowtrium`) and one PM2 process (`flowtrium-backend`). It does not change the `postgres` role, its password, any ownership, or any other database.

## Why

On 2026-12-03 a read-only check of production found PostgreSQL 18.6, `DB_USER=postgres`, a superuser, for all four connections. A superuser bypasses every database right. The history protection and the migration approvals of the canonical-lineage schema therefore protect nothing until this cutover is done.

## Order

| Phase | What | Back out by |
|---|---|---|
| 1 | Release the backend that validates the schema (`DB_SCHEMA_MODE=validate`), still as `postgres` | previous build and the old `.env` |
| 2 | Create the role, set its password, grant the manifest; the backend is not touched | `05-drop-role.sql` |
| 3 | Switch `.env` to the new role and restart once | the saved `.env` and one restart |
| 4 | Canonical-lineage structure (`migrations/canonical-lineage/01-structure.sql`) | `03-rollback-structure.sql`, while unused |
| 5 | Activation (`02-reconcile.sql`), a later phase with its own backend release | none: forward only |

No phase depends on a later one. Phase 1 works on today's schema and today's login. After phase 4 the backend refuses to start as a superuser, so phase 3 cannot be skipped. The previous backend, which synchronises the schema at startup, must not be started after phase 3: the restricted role may not alter tables.

## Variables

Run on the server, from the released backend directory. Check each value first.

```bash
cd ~/floatrium/Flowtrium_Backend      # confirm with: pm2 describe flowtrium-backend | grep -E 'exec cwd|script path'
APP_ROLE=flowtrium_app                # provisional; the preflight refuses a name that is taken
DB=flowtrium
PM2_APP=flowtrium-backend
ROLE_SQL=migrations/database-role
PW_FILE=/root/.flowtrium_app.pw
as_admin() { sudo -u postgres psql -X -v ON_ERROR_STOP=1 -d "$DB" "$@"; }
```

`psql -f` reads the files as the `postgres` system user. If that user cannot read the directory, copy `migrations/database-role` to a directory it can read; the files include one another, so keep them together.

## Phase 1: validate instead of synchronise

1. Build the release in the usual way, but do not restart yet.
2. Ask whether it would start. This reads the catalogs only:

   ```bash
   DB_SCHEMA_MODE=validate node dist/scripts/check-schema.js
   ```

   Expected: `PostgreSQL 18.6`, `login postgres (SUPERUSER)`, `The schema fits this backend.` **Stop on anything else**: every listed problem is missing schema that the old startup would have created silently. It needs a reviewed migration first.
3. Back up the settings, set the mode, restart once:

   ```bash
   umask 077
   cp -p .env ".env.before-validate-$(date +%Y%m%d%H%M)"
   grep -q '^DB_SCHEMA_MODE=' .env && echo "already set, edit by hand" || printf '\nDB_SCHEMA_MODE=validate\n' >> .env
   pm2 restart "$PM2_APP"
   pm2 logs "$PM2_APP" --lines 40 --nostream
   ```

   Expected in the log: `Database schema validated (login postgres)`, then `Server running on`.

## Phase 2: create the role

The backend keeps running as `postgres` throughout.

1. **Preflight**, read-only. Keep the output.

   ```bash
   as_admin -v app_role="$APP_ROLE" -f "$ROLE_SQL/01-preflight.sql"
   ```

   Stop if it does not end with `preflight passed`, or if it shows:
   - a right on a table or sequence for PUBLIC;
   - `public_may_create = t`. Removing that right (`REVOKE CREATE ON SCHEMA public FROM PUBLIC`) is a separate decision, because it affects every login;
   - an owner other than `postgres`;
   - a privileged function that is open to everyone or has no fixed `search_path`;
   - a table without a manifest entry that the backend needs.

2. **Connection rules.** The backend connects over TCP. A rule that matches database `flowtrium`, user `flowtrium_app` and the host in `DB_HOST` must use `scram-sha-256`:

   ```bash
   as_admin -c "SELECT line_number, type, database, user_name, address, auth_method, error FROM pg_hba_file_rules ORDER BY line_number" \
            -c "SHOW password_encryption"
   ```

   A `trust` rule for that address, or a missing rule, is a stop: changing `pg_hba.conf` affects other databases and needs its own approval.

3. **Create the role, without a password.** Nobody can log in with it yet.

   ```bash
   as_admin -v app_role="$APP_ROLE" -f "$ROLE_SQL/02-create-role.sql"
   ```

4. **Password.** Generated on the server, never shown, never an argument of a program, and kept out of the PostgreSQL log:

   ```bash
   sudo sh -c "umask 077; openssl rand -hex 32 | tr -d '\n' > $PW_FILE"
   sudo sh -c "{ echo \"SET log_statement = 'none'; SET log_min_duration_statement = -1; SET log_min_error_statement = 'panic'; SET pg_stat_statements.track = 'none';\"
                 printf \"ALTER ROLE $APP_ROLE PASSWORD '%s';\\n\" \"\$(cat $PW_FILE)\"; } | sudo -u postgres psql -X -q -v ON_ERROR_STOP=1 -d $DB"
   ```

   If an audit extension such as pgaudit is installed, stop and settle its logging first.

5. **Grants and verification.** The grants are one transaction and refuse a role that could do more than the manifest.

   ```bash
   as_admin -v app_role="$APP_ROLE" -f "$ROLE_SQL/03-grants.sql"
   as_admin -v app_role="$APP_ROLE" -f "$ROLE_SQL/04-verify-role.sql"
   ```

   Expected: `granted to flowtrium_app` and `role flowtrium_app verified`.

6. **Ask the released build with the new login.** This starts nothing. Use the `DB_HOST` and `DB_PORT` of `.env`.

   ```bash
   sudo cat "$PW_FILE" | ( read -r DB_PASSWORD || true; export DB_PASSWORD DB_USER="$APP_ROLE" DB_SCHEMA_MODE=validate; node dist/scripts/check-schema.js )
   ```

   Expected: `login flowtrium_app` without `(SUPERUSER)`, and `The schema fits this backend.`

Back out: `as_admin -v app_role="$APP_ROLE" -f "$ROLE_SQL/05-drop-role.sql"`, then `sudo rm "$PW_FILE"`.

## Phase 3: switch the backend

Choose a quiet time. One restart drops the old connection pool and opens the new one; requests fail for the few seconds it takes. There is no mixed state, because the pool belongs to the process.

1. **Where the settings come from.** `.env` does not override variables that PM2 already passes to the process. This prints names only:

   ```bash
   pm2 jlist | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{for(const p of JSON.parse(s))console.log(p.name,Object.keys(p.pm2_env).concat(Object.keys(p.pm2_env.env||{})).filter(k=>/^(DB_|NODE_ENV)/.test(k)))})'
   ```

   If `flowtrium-backend` lists a `DB_` name, stop: that value wins and must be changed where PM2 gets it.

2. **Write the new `.env`** next to the old one, then swap:

   ```bash
   umask 077
   SAVED=".env.before-role-$(date +%Y%m%d%H%M)"
   cp -p .env "$SAVED"
   { grep -vE '^(DB_USER|DB_PASSWORD|DB_SCHEMA_MODE)=' "$SAVED"; printf '\nDB_USER=%s\nDB_PASSWORD=' "$APP_ROLE"; sudo cat "$PW_FILE"; printf '\nDB_SCHEMA_MODE=validate\n'; } > .env.new
   grep -cE '^(DB_USER|DB_PASSWORD|DB_SCHEMA_MODE)=.+' .env.new     # expected: 3
   chmod --reference="$SAVED" .env.new && chown --reference="$SAVED" .env.new && mv .env.new .env
   ```

3. **Restart once, and only this process:**

   ```bash
   pm2 restart "$PM2_APP"
   pm2 logs "$PM2_APP" --lines 60 --nostream
   ```

   Expected: `Database schema validated (login flowtrium_app)`, `Bootstrap completed`, `Server running on`, and no `permission denied`.

4. **Identity.** Every connection of the backend must use the new role:

   ```bash
   as_admin -c "SELECT usename, client_addr, COUNT(*) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND usename IS NOT NULL GROUP BY 1, 2"
   ```

   A remaining `postgres` row is another program on this database. Identify it before phase 5: the activation refuses while it is connected.

5. **Health.** Use the port in `.env`:

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' "http://127.0.0.1:${PORT:-4000}/api/no-such-route"     # 401 or 404: the application answers
   pm2 describe "$PM2_APP" | grep -E 'status|restarts'
   ```

6. **Smoke tests**, by a person, with test data in a test project:
   - sign in as Owner, Manager and Employee; sign out;
   - open Dashboard, Projects, Tasks, Approvals, Files, Reports;
   - create a project, add a member, create a task and a subtask, assign them, comment;
   - upload a design, submit it, request a change, submit again, approve;
   - check that the notification arrives and can be marked as read;
   - change a role's permissions and change them back; send an invitation and cancel it;
   - if connected: the Google and WorkZen status pages;
   - delete the test task and the test project.

7. **Watch for denied access for at least a day**, so that the hourly and daily jobs have run:

   ```bash
   pm2 logs "$PM2_APP" --lines 2000 --nostream | grep -iE 'permission denied|42501' || echo none
   ```

   A denied statement means the manifest misses a right. Add it to `manifest.sql` with a reason, review it, and run `03-grants.sql` and `04-verify-role.sql` again; no restart is needed. Never solve it with `GRANT ALL`.

8. When everything is settled, remove the password file: `sudo rm "$PW_FILE"`. The `.env` backups contain the `postgres` password: keep them at mode 600 and delete them after the rollback period.

## Going back

**Before phase 4 or 5 (nothing canonical is in place):**

```bash
cp -p "$SAVED" .env && pm2 restart "$PM2_APP"
```

`$SAVED` already contains `DB_SCHEMA_MODE=validate` from phase 1; keep it. Data written meanwhile is ordinary data and stays. Removing the role is optional: `05-drop-role.sql` refuses while it is connected.

**After phase 4, before activation:** first remove the structure with `migrations/canonical-lineage/03-rollback-structure.sql`, with writes stopped. It refuses as soon as anything has used it. Then go back as above. Without that step a superuser login is refused at startup.

**After activation: forward only.** Do not return to `postgres` and do not start an older backend. A missing right is added through the manifest. A lost or leaked password is replaced as in phase 2 step 4, followed by a new `.env` and one restart. If the backend cannot run, keep it stopped and correct forward; the history stays protected while it is down.

## What the role may do

The manifest is `migrations/database-role/manifest.sql`. Anything not listed is denied.

| Rights | Tables |
|---|---|
| SELECT, INSERT | 4: `admin_audit_logs`, `design_revision_subtasks`, `modules`, `permissions` |
| SELECT, INSERT, DELETE | 14, among them `task_activity_logs`, `task_integrations`, `activity_events`, `project_members`, `roles` |
| SELECT, INSERT, UPDATE | 8, among them `task_statuses`, `project_statuses`, `organization_approval_workflows` |
| SELECT, DELETE | `workzen_employee_mappings`; `support_tickets` and `support_ticket_messages` if they exist |
| SELECT, INSERT, UPDATE, DELETE | 36 tables of ordinary working data |
| none | all canonical-lineage tables, and every table nobody has reviewed |

Besides that: `CONNECT` and `TEMPORARY` on this database (Sequelize's `findOrCreate` uses a temporary function), `USAGE` on schema `public`, and `USAGE` on the sequences behind the id columns it fills.

It is not a superuser, owns nothing, is a member of no role, and cannot create, alter, truncate or drop anything in the schema, pass on rights, switch off triggers, or issue or use an approval.

Rules for later migrations: run them as `postgres`, add every new table of the application to the manifest in the same change, and run `03-grants.sql` and `04-verify-role.sql` after the migration and before the new backend starts. There are no default privileges on purpose.

## Known limits

- The role can still connect to other databases on the server if those allow everyone (`CONNECT` is granted to PUBLIC by default). It has no rights on their tables unless they grant some to everyone. Changing that concerns the other databases and is out of scope.
- Whoever controls the server or the `postgres` login can bypass all of this. Keep `postgres` for administration only.
- The application can still change and delete ordinary working data; that is its job. Only the canonical history is protected against it.
