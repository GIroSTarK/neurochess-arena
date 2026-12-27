# Saved-credential encryption-key rotation

Rotate the single AES-GCM key from [ADR-0014](decisions/0014-encrypted-provider-credentials.md) offline. This re-encrypts saved records without changing upstream provider keys. Keep **all API writers stopped until configuration and database agree**. On any uncertain result go to [interruption and rollback](#interruption-and-rollback).

## Preconditions and recovery material

- Use the reviewed Linux deployment checkout, Node 24 and an API image with the [compiled CLI](../apps/api/src/credentials/rotate-cli.ts). Prepare the [production shell](operations.md#production-compose) for the recorded project and volume, including after recovery.
- Verify [independent retrieval](recovery.md#prepare-independent-secret-recovery) of the current key and ID, API environment and age identity. Retain each pair until dependent backups actually expire and incident holds end.
- Rehearse rotation and reversal in isolation with representative data. Allow time, WAL and disk for **one transaction** across the table, scanned in batches of 250. Check [backup capacity](recovery.md#backup-capacity) for all copies.
- Keep release and image IDs, original `API_ENV_FILE` path, old/new key IDs, backup identities and aggregate checks in a private maintenance record. Exclude keys, envelopes, account IDs, connection strings and provider data. Disable tracing and recording.

## Stop writers and prepare the new pair

Complete [planned maintenance](operations.md#planned-maintenance) through the verified pre-change backup. Record its old key version. Keep PostgreSQL running without other clients. Missing keys, failed readback or unavailable independent recovery block rotation.

Choose a never-used ID of 1–64 ASCII letters, digits, underscores or hyphens. Replace the example ID. Generate a 32-byte key and write the protected manifest once. Use a fresh directory. If a previous manifest exists, resolve that operation first.

```sh
umask 077
mkdir -m 0700 /run/neurochess-rotation
node --input-type=module <<'JS'
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
const deployment = parseEnv(readFileSync('/etc/neurochess/deploy.env', 'utf8'));
const environment = parseEnv(readFileSync(deployment.API_ENV_FILE, 'utf8'));
const manifest = {
  confirm: 'rotate-provider-credentials-v1',
  old: {
    keyId: environment.CREDENTIAL_ENCRYPTION_KEY_ID,
    key: environment.CREDENTIAL_ENCRYPTION_KEY,
  },
  next: {
    keyId: 'provider-keys-2026-rotation1',
    key: randomBytes(32).toString('base64'),
  },
};
writeFileSync('/run/neurochess-rotation/keys.json', JSON.stringify(manifest), {
  mode: 0o600, flag: 'wx',
});
JS
```

Import the new pair into deployment storage and the independent encrypted recovery store. Retrieve and compare in another protected session without printing it. Files under `/run` can disappear on restart. Never put key values in arguments, history, chat or logs.

## Authenticate, rotate and verify

The one-shot command inherits verified database TLS and the readable public certificate from `migrate`. It starts no server and calls no provider. Use the manifest owner's numeric UID/GID. The CLI requires a regular file of at most 8 KiB with no group or other permissions.

```sh
rotation_command() {
  check_production_mount || return 1
  owner=$(stat -c '%u:%g' /run/neurochess-rotation/keys.json) || return 1
  production_compose run --rm --no-deps --user "$owner" \
    -v /run/neurochess-rotation/keys.json:/rotation-keys.json:ro \
    migrate node apps/api/dist/credentials/rotate-cli.js "$1" /rotation-keys.json
}
```

Run one row at a time. Require exit zero, `credential_maintenance` with `success` and the **same `rows` count** throughout. Stop on any failure.

| Order | Command                       | Gate                                                                                         |
| ----- | ----------------------------- | -------------------------------------------------------------------------------------------- |
| 1     | `rotation_command verify-old` | Authenticate the whole table with the current key. Record the count.                         |
| 2     | `rotation_command rotate`     | Re-encrypt, compare plaintext on readback and authenticate all resulting rows before commit. |
| 3     | `rotation_command verify-new` | Authenticate the committed table with the new key before switching configuration.            |

Each [transaction](../apps/api/src/credentials/rotation.ts) rejects other clients and takes an exclusive table lock. It binds ciphertext to owner, provider and credential ID. Writes replace the key ID, nonce, tag and ciphertext while preserving identity, labels, suffixes and timestamps. Unknown IDs, mixed keys, tampering or SQL errors abort the transaction. The lock ends at commit. Keep writers offline.

PostgreSQL enforces a 5 s lock timeout and 30 s timeouts for each SQL statement and each idle interval in an open transaction. Investigate any timeout before retrying. Never raise these limits to hide contention or a stalled operation. If the outcome is uncertain, follow [interruption and rollback](#interruption-and-rollback).

## Switch configuration and reopen

After `verify-new` succeeds, write a separate file preserving other settings. Require exactly one literal assignment per encryption setting. Choose an unused output path and retain the old file. For reversal skip generation and select the verified original file.

```sh
node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
const deployment = parseEnv(readFileSync('/etc/neurochess/deploy.env', 'utf8'));
const keys = JSON.parse(readFileSync('/run/neurochess-rotation/keys.json', 'utf8'));
let environment = readFileSync(deployment.API_ENV_FILE, 'utf8');
for (const [name, value] of [
  ['CREDENTIAL_ENCRYPTION_KEY_ID', keys.next.keyId],
  ['CREDENTIAL_ENCRYPTION_KEY', keys.next.key],
]) {
  const pattern = new RegExp(`^${name}=.*$`, 'gm');
  if ([...environment.matchAll(pattern)].length !== 1) throw new Error('INVALID_API_CONFIGURATION');
  environment = environment.replace(pattern, `${name}=${value}`);
}
writeFileSync('/etc/neurochess/api-rotated.env', environment, { mode: 0o600, flag: 'wx' });
JS
```

1. In `/etc/neurochess/deploy.env` select `API_ENV_FILE=/etc/neurochess/api-rotated.env` or the verified path for this switch. Privately compare both settings to the independently stored pair. Run `production_compose config --quiet`.
2. [Recreate the API](operations.md#service-startup) and require readiness. Before Caddy or the timer starts, [take and identify a fresh backup](recovery.md#manual-backup) under the selected key version.
3. Follow [reopening checks](operations.md#reopen-after-maintenance). While access remains restricted, check metadata and model discovery through the authenticated UI with an operator-owned saved credential. Distinguish provider outages from decryption failures. Never use another person's key or trigger inference. Leave continuation to the user.
4. After verification and independent recovery checks, remove only `/run/neurochess-rotation/keys.json` and its empty directory. Apply secret retention to the old environment and keys. File removal cannot erase storage snapshots.

## Interruption and rollback

Reload the [production](operations.md#production-compose) and [rotation](#authenticate-rotate-and-verify) functions. After a reboot, recover the **same** manifest pairs from independent storage.

If public access resumed, repeat [planned maintenance](operations.md#planned-maintenance) with the current pair to preserve later saves and revocations. Otherwise [pause scheduled jobs](operations.md#pause-scheduled-jobs), stop any restarted API and disconnect other clients.

An open transaction rolls back on disconnect. A lost commit acknowledgement leaves the outcome uncertain. Confirm the one-shot container and its connection are gone. Run both verifiers even if the first fails. Check both statuses and row counts.

```sh
if rotation_command verify-old; then old_status=0; else old_status=$?; fi
if rotation_command verify-new; then new_status=0; else new_status=$?; fi
printf 'verify-old=%s verify-new=%s\n' "$old_status" "$new_status"
```

| Verified state                                                         | Action                                                                                                              |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Only old succeeds with positive count                                  | Use the original file and [reopen](#switch-configuration-and-reopen) or fix the cause and retry rotation.           |
| Only new succeeds with positive count                                  | Complete the new switch or reverse below. Repeating `rotate` fails.                                                 |
| Both succeed with zero rows                                            | Explicitly select a retained pair and record the choice.                                                            |
| Neither succeeds, counts conflict or both succeed with positive counts | Stay closed. Check database, release, clients, manifest and isolated integrity. Never edit or discard suspect rows. |

**To reverse**, run `rotation_command verify-new` with writers stopped. Use its current count, which can change after reopening. Run `rotation_command rollback` then `rotation_command verify-old` one at a time. Require success and that count from each. New nonces and ciphertext are expected. On uncertainty repeat both verifiers. [Switch back](#switch-configuration-and-reopen) to the original file, recreate, back up and reopen.

Never restore an old snapshot over later changes to undo rotation. For database loss use [isolated recovery and reconciliation](recovery.md#restore-into-isolation) with matching keys. Rotation cannot recover missing material or revoke an exposed provider key upstream.

## Verification boundary

- `npm run test:integration -- apps/api/test/credential-rotation.integration.test.ts` covers multi-batch rotation, owner scope, metadata, reversal, repeat refusal, corruption, competing clients and cancellation.
- `npm run test:unit -- apps/api/src/credentials/rotate-cli.test.ts` checks fixed error output.
- Rehearse live secret retrieval, host loss and representative maintenance duration separately. Retain dated [release evidence](operations.md#release-checklist).
