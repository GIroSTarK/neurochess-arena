# Backup and recovery

| Task                       | Start here                                                                                                                                                                                                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Protect a deployment       | [Independent recovery](#prepare-independent-secret-recovery) → [schedule backups](#configure-and-run-backups)                                                                                                                                                      |
| Back up during maintenance | [Capacity](#backup-capacity) → [manual backup](#manual-backup) → [identify the object](#identify-a-verified-backup)                                                                                                                                                |
| Recover from an incident   | [Fence the old owner](#fence-the-previous-production-owner) → [restore](#allocate-a-fresh-recovery-project) → [reconcile](#reconcile-and-validate-before-reopening) → [promote](#promote-the-recovered-volume) → [reopen](#restore-routing-backups-and-monitoring) |
| Rehearse safely            | [Synthetic acceptance and live checks](#repeatable-acceptance)                                                                                                                                                                                                     |

## Retention and ownership

The deployment owner targets a **24-hour RPO** (snapshot age) and **two-hour RTO** from incident declaration through retrieval, reconciliation, validation and controlled cutover. Report missed targets. Never skip privacy checks to meet them.

- **Seven days.** Use a dedicated private, non-versioned OCI Standard bucket in Frankfurt. The [lifecycle rule](../deploy/recovery/lifecycle.json) makes `database/` objects eligible for asynchronous deletion. Check actual expiry daily. Avoid archive tiers and retention rules delaying removal or recovery.
- **Private records.** Dumps contain authentication, games, analysis and encrypted credentials. Deletion cannot rewrite previous backups, downloads or operator copies. Preserve [guest expiry and room retention](product.md#shared-room-retention). Never replace a seat, renew access, end a room or infer solo-game deletion from expiry alone.
- **Access.** Limit the bucket, recovery hosts, keys and records to the owner and designated operator. Review on personnel change. No user or API access, public links, web directories or CI uploads. Host administrators are trusted.

## Prepare independent secret recovery

Follow [host prerequisites](operations.md#host-and-network). On both hosts verify the architecture and SHA-256 of age 1.3.2 and retain provenance. See [age releases](https://github.com/FiloSottile/age/releases/tag/v1.3.2), [age usage](https://github.com/FiloSottile/age#usage).

Generate the identity on the recovery operator's protected machine. Send only the public recipient to the backup job.

```sh
umask 077
age-keygen -o backup-identity.txt
age-keygen -y backup-identity.txt > backup-recipients.txt
```

Keep the identity in an independent encrypted password manager and an encrypted offline copy. Retrieve without the VM or its instance principal. Materialize it only during isolated recovery, preferably under `/run/neurochess-recovery` (0700, file 0600). Never put it beside a dump, in Git, images, logs or the bucket.

- Keep the entire [deployment secret set](operations.md#secrets-and-database-tls) in deployment storage and a separate encrypted recovery store. Include database passwords, certificates, auth, SMTP, OAuth and the exact credential-encryption key and ID. Test access from a second session or device.
- Record **identifiers only** in the private off-host inventory. Include secret versions, recipient fingerprint, project and volume, commit, immutable image IDs and migration journal. Retain old versions through actual expiry of every dependent backup and resolution of incident holds.
- Age protects the archive. The separate AES-GCM key protects saved provider keys. Losing either key loses its protected content. Never reuse an ID for different key material. Follow [offline rotation](credential-rotation.md). Revoke compromised keys upstream too. Missing keys must prevent dispatch while preserving metadata, deletion and explicit replacement.

## Configure and run backups

Use the operator identity to provision the bucket. Check [actual capacity](#backup-capacity) first. Grant the regional storage service lifecycle access. Limit the VM instance principal to this bucket with `read buckets` (`BUCKET_READ` for bucket and lifecycle checks), `OBJECT_INSPECT`, `OBJECT_READ` and `OBJECT_CREATE`. No overwrite, delete, policy edits or secret-store access. See [Required OCI permissions](https://docs.oracle.com/en-us/iaas/Content/Identity/Reference/objectstoragepolicyreference.htm), [OCI quotas](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm), [lifecycle policy and permissions](https://docs.oracle.com/en-us/iaas/Content/Object/Tasks/usinglifecyclepolicies.htm).

Inspect the current policy before this one-time operator command. It replaces the entire policy on the dedicated bucket.

```sh
oci os object-lifecycle-policy put --namespace-name YOUR_NAMESPACE \
  --bucket-name neurochess-backups --region eu-frankfurt-1 \
  --from-json file://deploy/recovery/lifecycle.json
```

### Backup capacity

- Reserve 3 GiB staging for plaintext, ciphertext and readback, each capped at 1 GiB. Allow ten minutes per subprocess and 35 minutes per service run.
- The job verifies privacy, disabled versioning, the exact enabled rule and bounded inventory. It refuses uploads exceeding **8 GiB** total. Verify at least 16 current-size copies fit. Fourteen scheduled 512 MiB copies use 7 GiB. Budget separately for delayed expiry, catch-up and every manual copy, including both sides of a key switch or reversal.
- Recheck as data grows. The cap cannot detect other tenancy usage. Verify remaining free storage, requests and pricing before activation. Reassess targets and capacity before outgrowing these limits.

### Set the backup target

Copy the [backup template](../deploy/recovery/backup.example.json) to `/etc/neurochess/backup.json` (0600). Supply namespace, bucket, public recipient path and actual production PostgreSQL container. Use role `neurochess`. Before **every** setup or manual run verify [the mount](operations.md#production-compose) and match `database` to the API without printing `DATABASE_URL`.

| Installation    | Database                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------------ |
| Original        | `neurochess`                                                                                                 |
| After promotion | Exact `nc_restore_*` name returned by restore. The original default database can still exist on this volume. |

### Install and enable the timer

Verify the [target](#set-the-backup-target), tools and paths. The service needs Docker administration and uses the container's local socket. Keep the timer stopped until the first service run passes.

```sh
install -m 0644 deploy/recovery/neurochess-backup.service /etc/systemd/system/
install -m 0644 deploy/recovery/neurochess-backup.timer /etc/systemd/system/
systemctl daemon-reload
systemctl start neurochess-backup.service
```

[Identify that backup](#identify-a-verified-backup) before enabling the timer. Persistent catch-up can immediately replace the evidence. Check both daily events, **02:00 and 14:00 UTC**.

```sh
systemctl enable --now neurochess-backup.timer
systemctl list-timers neurochess-backup.timer
```

### Manual backup

Before a planned change, [pause scheduled jobs](operations.md#pause-scheduled-jobs) and [stop writers](operations.md#stop-writers). For a post-switch backup leave the verified API running. Keep Caddy and the timer stopped in both cases. Verify [capacity](#backup-capacity) and [target](#set-the-backup-target). Confirm no backup service or manual job is running.

```sh
check_production_mount
node scripts/recovery/run.ts backup /etc/neurochess/backup.json
```

[Identify the new object](#identify-a-verified-backup) before continuing. Never interrupt a dump or steal `running/`. The job cleans staging on normal exit including failure. After abrupt termination confirm **all** jobs stopped before removing only the abandoned directory. Removal cannot guarantee secure erasure.

### Backup evidence

[PostgreSQL custom dumps](https://www.postgresql.org/docs/18/backup-dump.html) capture a consistent snapshot excluding later writes, cluster roles and external secrets. The [job](../scripts/recovery/run.ts) encrypts before upload, uses unique names without overwrite, checks upload integrity and compares SHA-256 after download. After cleanup it atomically replaces `/var/lib/neurochess-backup/status.json`. Journals contain aggregate outcomes only.

The [monitor](operations.md#operational-monitoring) checks UTC `startedAt` and `completedAt` ending in `Z` with whole seconds or three fractional digits. It accepts identical rereads. New results must advance both timestamps. Measure age from start with `backupMaxAgeSeconds` set to 86400. A success without configured cadence triggers `BackupUnknown`.

| Evidence                                    | Effect                                                                                                           |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Fresh success                               | Clears failure and stale status. Prove restoration separately.                                                   |
| Successful snapshot over 24 h old           | `BackupStale`. Killed or locked jobs may leave old evidence.                                                     |
| Failed job or readback                      | `BackupFailure` until success. Replaces previous timestamps. Cannot start stale, preserves existing stale alert. |
| Missing, invalid, future or regressing data | `BackupUnknown`. Active backup alerts stay open. Check collector absence separately.                             |

### Identify a verified backup

Match **every** scheduled and manual success before another run replaces its status.

1. Require successful exit, fresh `success` and both timestamps matching this run. Confirm source and destination. Convert exact start time to the object prefix, for example `2026-12-13T02:00:00.123Z` → `database/2026-12-13T02-00-00.123Z-`.
2. In the operator's private console require exactly one match with UUID and `.dump.age` suffix, nonzero size within limits and consistent creation time. Failed readback can leave an object. Recency alone proves nothing.
3. Record namespace, bucket, full name, size, ETag, timestamps, database and [matching versions](#prepare-independent-secret-recovery) off-host. Compare exact metadata on retrieval. Missing or ambiguous evidence blocks use. Take a new verified copy before planned changes.

## Restore into isolation

For an incident record declaration time, last known good release and chosen host. Preserve original storage, configuration and images privately. Never restore onto a production volume. For a [synthetic rehearsal](#repeatable-acceptance) use only disposable infrastructure and data.

### Fence the previous production owner

Restrict [ingress](operations.md#host-and-network) first. Establish the last possible write on the old host. Stop all old API, migration, backup, collector and database owners before promotion. Preserve evidence even when no new backup is possible.

- **Trusted, reachable host.** Use the current [production configuration](operations.md#production-compose) and recorded old volume. [Pause scheduled jobs](operations.md#pause-scheduled-jobs), let active backups finish, then [stop writers](operations.md#stop-writers). Stop PostgreSQL after disconnecting clients. Inspect every owner. Investigate drain failures and failed inspections. Missing services must agree with inventory.
- **Replacement.** If trusted and reachable, first perform that shutdown on the old host. For a lost or untrusted host use the OCI control plane directly. In either case confirm the VM is stopped, prevent restart, quarantine network access and remove instance-principal permissions before transfer. DNS changes cannot stop writers or cached clients. If fencing is uncertain, keep recovery private.

Once the API has stopped, finish shutdown on the trusted host.

```sh
check_production_mount
production_compose stop postgres
for service in web api postgres; do
  container=$(production_compose ps -aq "$service")
  test -n "$container"
  test "$(docker inspect --format '{{.State.Running}}' "$container")" = false
done
```

Use the same host only with trusted OS, daemon, storage and space for both volumes and staging. Otherwise provision a [clean replacement](operations.md#host-and-network) within budget. Restore and promote on that **one recovery host**. Docker named volumes are host-local.

Retrieve the [verified archive](#identify-a-verified-backup) and [independent secrets](#prepare-independent-secret-recovery) with operator credentials. Untrusted [restore SQL](https://www.postgresql.org/docs/18/app-pgrestore.html) can execute arbitrary code. Retrieve the [matching checkout and images](operations.md#artifacts-and-rollout), including any qualified fallback. Load the protected archive with `docker image load --input <archive-path>` or pull immutable digests. Compare IDs and architecture. A rebuild requires fresh qualification.

### Allocate a fresh recovery project

Work from `/opt/neurochess` on the recovery host with exclusive control of Docker. Load the [shell functions](operations.md#production-compose), including `mounted_volume`. Defer selecting the new production volume until promotion. Stop on any error. Never reuse a project, even after container removal. Its volume and secrets may serve production.

```sh
set -eu
umask 077
suffix=$(openssl rand -hex 16)
recovery_project="nc-restore-$suffix"
recovery_dir="/etc/neurochess/$recovery_project"
recovery_container="$recovery_project-postgres"
recovery_volume="${recovery_project}_restored-data"
recovery_network="${recovery_project}_database"
printf '%s\n' "$recovery_project" "$recovery_container" "$recovery_volume" "$recovery_network"
```

Record these names privately. Check against all active, stopped and retained projects and adopted volumes on both hosts. Stop on a match, incomplete inventory or lookup failure, including unattached volumes.

```sh
volumes=$(docker volume ls -q --filter "name=$recovery_project")
containers=$(docker ps -aq --filter "name=$recovery_project")
networks=$(docker network ls -q --filter "name=$recovery_project")
test -z "$volumes$containers$networks"
mkdir -p /etc/neurochess
mkdir "$recovery_dir"
```

Set `db_secrets="$recovery_dir/secrets"`. Generate [new passwords](operations.md#new-database-only) and a [certificate pair](operations.md#certificate-pair) there. The [isolated project](../deploy/recovery/compose.yml) has only PostgreSQL, an internal network, [TLS access rules](../deploy/recovery/pg_hba.conf) and no published ports. Check the stopped container's actual mount before startup.

```sh
recovery_compose() {
  SECRETS_DIR="$recovery_dir/secrets" docker compose --project-name "$recovery_project" \
    --env-file /dev/null -f deploy/recovery/compose.yml "$@"
}

recovery_compose config --quiet
recovery_compose create postgres
test "$(mounted_volume "$recovery_container")" = "$recovery_volume"
recovery_compose up -d --no-recreate --wait postgres
```

Copy the [restore template](../deploy/recovery/restore.example.json) to `$recovery_dir/restore.json`. Supply the exact container name, archive, private staging directory and temporary age identity paths. JSON cannot expand shell variables. Never relabel a production container for restore.

```sh
node scripts/recovery/run.ts restore "$recovery_dir/restore.json"
```

[Restore](../scripts/recovery/restore.ts) checks the isolation label, internal networks and ports. It authenticates the entire age stream before creating `nc_restore_` plus 32 lowercase hex digits from `template0` with owner `neurochess`. It runs `pg_restore --no-owner --no-privileges --exit-on-error --single-transaction`. Record the returned name and elapsed time.

Wrong keys or damaged ciphertext fail before creation. SQL failure leaves a new empty database. Diagnose it by exact identity. Never clean an existing database or retry against a populated target.

## Reconcile and validate before reopening

Keep real data on the isolated network. No API server, Caddy, mail, inference or user sessions. The only planned writes here are reviewed migrations and required reconciliation. Run [interactive tests](#repeatable-acceptance) on separate synthetic data.

1. Establish every deletion, revocation, password and identity change from snapshot `startedAt` through the last possible write. Use the surviving authoritative database, independent privacy requests and incident records. Reconcile upstream provider revocations.
2. **Keep recovery private** if evidence is incomplete or a mailbox, provider subject or authentication method changed. Use a later authoritative source or reviewed forward repair. Silence or successful sign-in cannot establish consent.
3. Match the backup's build, migration journal and [analysis manifest](architecture/analysis.md#engine-and-analysis-profile) to inventory. Check [supported schema and data origin](reference/migrations.md#supported-starting-points). Select a reviewed image compatible with the restore and [ADR-0022](decisions/0022-restored-password-invalidation.md). Set `recovery_image` to its immutable reference.
4. Prepare `$recovery_dir/recovered-api.env` (0600) following the [API template](operations.md#api-environment). Generate and independently store a **new `BETTER_AUTH_SECRET`** for signed links and cookies. Preserve the exact recovered credential-encryption pair. Use the generated database, new application password, host `postgres`, `sslmode=verify-full` and `sslrootcert=/run/secrets/postgres-cert`. Use literal values compatible with both Docker and Compose.

Run reviewed forward migrations in isolation and repeat to verify the journal. Keep an incompatible restore isolated.

```sh
isolated_run() {
  docker run --rm --read-only --cap-drop ALL --security-opt no-new-privileges:true \
    --network "$recovery_network" --env-file "$recovery_dir/recovered-api.env" \
    -v "$recovery_dir/secrets/postgres-cert.pem:/run/secrets/postgres-cert:ro" "$@"
}
isolated_run "$recovery_image" node packages/database/dist/migrate-cli.js
isolated_run "$recovery_image" node packages/database/dist/migrate-cli.js
```

### Operator reconciliation

Always reconcile, including when no deletions are known. Copy the [v2 manifest](../deploy/recovery/reconcile.example.json) to `$recovery_dir/reconcile.json` (0600). Keep it private through incident expiry. The [CLI](../apps/api/src/operations/reconcile-cli.ts) accepts at most 1 MiB. The [strict schema](../packages/database/src/recovery-repository.ts) limits each list to 10,000 entries. Never truncate a request.

| Field                           | Required content                                                                                                             |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `confirm`, `invalidateSessions` | `"reconcile-isolated-restore-v2"` and `true`. Invalidate all account sessions and database-backed recovery and OAuth tokens. |
| `accounts`                      | Deleted user UUIDs. Use canonical account and room cleanup.                                                                  |
| `history`                       | Surviving owners' `userId` and `gameId` pairs. Resolve clear requests to individual terminal games.                          |
| `credentials`                   | Surviving owners' `userId` and `credentialId` pairs for revoked credentials.                                                 |
| `invalidatePasswords`           | Each affected surviving user UUID once. Supply `[]` only after verifying no affected users.                                  |
| `guests`, `invitations`         | Optional. Expire only the listed guest sessions and disable invitations for the listed rooms. Use UUIDs.                     |

Verify password changes against the authoritative UUID, mailbox and method. Never collect passwords, hashes or reset links, rebind by email or add a password to an OAuth-only account. The transaction requires exactly one matching password method, clears its hash and preserves binding and verification for a [fresh reset](product.md#emailpassword-lifecycle). Changing the auth secret alone cannot do this.

Close every other database client. Run with the manifest owner's UID/GID to read the protected file without elevated capabilities.

```sh
manifest="$recovery_dir/reconcile.json"
owner=$(stat -c '%u:%g' "$manifest")
isolated_run --user "$owner" -e RECOVERY_ISOLATED=true \
  -v "$manifest:/recovery-manifest.json:ro" "$recovery_image" \
  node apps/api/dist/operations/reconcile-cli.js /recovery-manifest.json
```

Require successful exit and `restore_reconciliation` success. The transaction rejects ordinary database names, concurrent clients and history deletion of unfinished games. Resolve lifecycle conflicts from authoritative evidence without fabricating moves or results. Repeat the same manifest after uncertain acknowledgement only under continued isolation.

### Read-only validation

- Check journal and representative complete histories through the deterministic engine. Compare legal UCI moves, final FEN, result, canonical PGN, invocation counts and provenance, analysis prefixes and profiles.
- Verify removals, invalidations, room entitlements, retained opponent history and analysis, guest expiry and invitation state against the decisions above. Preserve shared records under [retention rules](product.md#shared-room-retention). Never renew guests, reconstruct invitation secrets or impersonate users.
- Leave unfinished AI games for explicit [paused recovery](product.md#recovery-by-mode) and fresh control by their owners. No live moves, socket or credential trials on restored user records.
- Record only identifiers for the release, backup and secret versions, decisions, aggregate counts, duration and pass/fail results. Obtain owner sign-off. Remove temporary age identity and plaintext staging. Retain runtime secrets and independent copies. Set short incident expiry for old storage and sensitive files.

### Promote the recovered volume

Work **only on the recovery host**. Confirm the old owner remains fenced. Compare the actual mount and these paths with the verified inventory.

```sh
test "$(mounted_volume "$recovery_container")" = "$recovery_volume"
printf '%s\n' "$recovery_volume" "$recovery_dir/secrets" "$recovery_dir/recovered-api.env"
```

On replacement create `/etc/neurochess/deploy.env` from the [template](../deploy/.env.example). On the same host preserve the previous configuration privately before editing. Set `RECOVERED_VOLUME`, `SECRETS_DIR` and `API_ENV_FILE` to the three values above in order. Keep the qualified image pair, original origins and valid proxy subnet. Confirm the new auth secret, restored encryption pair and database selection privately.

Close validation clients. Stop the isolated server before attaching its volume to production. Use the [production functions](operations.md#production-compose) to apply the [override](../deploy/recovery/promote.override.yml) and its recovered-database access policy.

```sh
recovery_compose stop postgres
test "$(docker inspect --format '{{.State.Running}} {{.State.ExitCode}}' "$recovery_container")" = 'false 0'
production_volume="$recovery_volume"
production_compose config --quiet
production_compose create --force-recreate postgres
check_production_mount
production_compose up -d --no-recreate --wait postgres
production_compose run --rm --no-deps migrate
```

[Start the API](operations.md#service-startup) with Caddy stopped. Verify private readiness, database and journal identity. Record the adopted volume. Never restart the isolated server or use `down --volumes` on its project. Remove only the stopped container when decommissioning it.

### Restore routing, backups and monitoring

1. On the **same host**, keep DNS and Caddy volumes. On a **replacement**, keep both names and move A/AAAA records or the public IP only after fencing and private validation. Remove stale routes. Keep 443 restricted. Allow [HTTP challenges](https://caddyserver.com/docs/automatic-https#http-challenge) on port 80 for new certificates. Never copy suspect keys or bypass TLS verification.
2. Start Caddy with `production_compose up -d web`. From an allowed client verify [both origins](operations.md#probes-and-acceptance), certificates, release, source downloads, Stockfish and reconnect. Resolve both names explicitly to the replacement until DNS agrees. Use dedicated test identities to verify fresh sign-in, retained private history, rejection of old account sessions, SMTP and OAuth. Recheck removals privately.
3. On replacement, transfer the scoped bucket and metric permissions to the new VM only. Verify access on either path. Keep the private bucket, topic and alarm IDs. Restore only the public backup recipient. Verify [the target](#set-the-backup-target) uses the production container and generated database. [Run and identify a new backup before enabling the timer](#install-and-enable-the-timer). Check both scheduled events.
4. [Configure and activate monitoring](operations.md#install-and-activate-monitoring), including local directory setup on the replacement. Verify fresh promoted-database evidence, ingestion, heartbeat, firing, resolution and owner delivery. Never run two collectors for the same service.
5. Obtain owner approval. Restore normal HTTPS ingress and retest both origins independently. Record host, volume, routing, images, secret versions and measured recovery time. Users sign in again. Direct affected owners to request a fresh reset.

### Subsequent rollout and rollback

Use [planned maintenance](operations.md#planned-maintenance) with the adopted volume, matching API database and backup target. Keep ingress restricted and stop the candidate on failure. Fix forward or qualify [rollback](operations.md#application-rollback-compatibility) on current data and secrets. Recheck journal, retained analysis, session denial, sign-in, sockets and web release. Never reverse SQL or switch back to stale storage or an old writer. Further restoration requires a fresh project and reconciliation.

## Repeatable acceptance

Check [Phase 6 availability](roadmap.md#phase-6--frontend-redesign). The [automated drill](../test/recovery/run.mjs) runs only on Windows x64, Linux x64 and Linux ARM64. If you develop on macOS, run it on a supported host.

With a complete deployment build, Docker, OpenSSL and network access for checksum-pinned age 1.3.2, run `npm run build:deployment:test` then `npm run test:recovery`. Repeat after schema, credential or backup changes.

The [drill](../test/recovery/restore.test.ts) uses disposable PostgreSQL 18, internal networks and TLS. Use synthetic identities, injected providers, fixture mail and blocked external dispatch. **Never run these state-changing checks on actual restored users or games.**

| Stage                 | Required rehearsal evidence                                                                                                                                                                                                                                                                                             |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backup and isolation  | Encrypt, read back, retrieve independent keys, reject a wrong age identity and validate the recovered journal.                                                                                                                                                                                                          |
| Before reconciliation | Use fixture sessions to check private replay, PGN, analysis, invocations, removed access and guest expiry. Exercise explicit paused recovery, fresh controllers, sockets and restart synchronization. Test deletion cascades, correct credential decryption and safe wrong/missing-key failure only on disposable data. |
| Reconcile             | Demonstrate post-snapshot changes need reapplication. Require rejection of old account sessions, retained opponent access and a listed password rejected with 401 and no session. Verify a new single-use reset permits explicit sign-in and an unaffected user still signs in.                                         |
| Promote               | Adopt the local volume with the real override and fresh auth secret. Sign in again, read retained private history and back up the promoted database.                                                                                                                                                                    |

Report aggregate sizes and elapsed time only. The two-hour local limit cannot establish real recovery time, OCI access, durability or delivery.

**Before launch and quarterly**, rehearse both host paths with representative data. Include replacement capacity, fencing, independent image and secret retrieval, cloud permissions, routing, TLS, backup, monitoring and notification delivery. Rehearse denied upload and recovery in isolation. Include [rollback](operations.md#application-rollback-compatibility) for public updates. Record revision, environment, data size, timings and results in [release evidence](operations.md#release-checklist).
