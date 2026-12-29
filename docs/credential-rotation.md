# Offline rotation of saved credential keys

The [maintenance CLI](../apps/api/src/credentials/rotate-cli.ts) rotates the single AES-GCM key described in [ADR-0013](decisions/0013-encrypted-provider-credentials.md). This changes how the API encrypts saved credentials. Users’ upstream provider keys stay the same.

## Before rotation

- Stop the API and other database clients. Prevent reconnection throughout verification, rotation and the configuration switch, including between commands. Verify that the database and both key versions can be recovered independently.
- Supply `DATABASE_URL` with [verified TLS](development.md#database-tls-checks) in the process environment. Leave `NODE_TLS_REJECT_UNAUTHORIZED` unset. The CLI rejects `0` in every environment. The compiled CLI does not load the root `.env`. Keep keys outside PostgreSQL, Git, command arguments, logs and terminal output.
- Prepare a private regular file of at most 8 KiB with no group or other permissions. The [strict JSON schema](../apps/api/src/credentials/rotation.ts) requires `confirm` set to `rotate-provider-credentials-v1` and two objects, `old` and `next`.
- Both objects must meet the [environment contract for credential keys](development.md#environment-contract). Each `keyId` must contain 1–64 ASCII letters, digits, underscores or hyphens. Each `key` must encode 32 random bytes as 44 characters of canonical base64. Use distinct keys and IDs. Never reuse an ID for different material.

## Verify, rotate and switch

Run the compiled CLI from the repository root with a mode and the path to the protected manifest. The first command verifies every record with the current key.

```sh
node apps/api/dist/credentials/rotate-cli.js verify-old "$manifest"
```

Run each mode separately. Require exit zero, a `credential_maintenance` success event and the same row count at every step.

1. `verify-old` authenticates all rows with the current key.
2. `rotate` re-encrypts, verifies plaintext on readback and authenticates the updated table in one transaction.
3. `verify-new` authenticates committed rows with the new key.
4. Set `CREDENTIAL_ENCRYPTION_KEY_ID` and `CREDENTIAL_ENCRYPTION_KEY` together to the verified new pair. Confirm the selected pair and database before allowing writes.

Each transaction checks `pg_stat_activity` once and refuses to proceed if another client is connected to this database. It then takes an [`ACCESS EXCLUSIVE` lock](https://www.postgresql.org/docs/18/explicit-locking.html#LOCKING-TABLES) on `provider_credentials` until the transaction ends. New database connections remain possible.

The CLI reports failures without the underlying cause. Check for timeouts when diagnosing a failure. Each transaction sets `lock_timeout` to 5 seconds and both `statement_timeout` and `idle_in_transaction_session_timeout` to 30 seconds. The statement limit applies to each SQL statement individually.

Allow time and space for the entire table, scanned in batches of 250. Keep each key pair recoverable for as long as any retained data depends on it.

## Interruption and reversal

A lost commit acknowledgement leaves the outcome uncertain. Keep writers stopped, confirm the previous process and connection have exited and run both verifiers with the same manifest. With positive row counts, only the matching pair may succeed. If both succeed with zero rows, explicitly choose the pair. If neither succeeds or results conflict, keep access closed and investigate without editing rows.

To reverse, verify the new pair, run `rollback`, verify the old pair and switch the API back to it. Require a consistent count within the reversal. Never overwrite later saves or revocations with an earlier database snapshot.

The [integration suite](../apps/api/test/credential-rotation.integration.test.ts) covers multi-batch rotation, reversal, corruption, competing clients and cancellation. [CLI tests](../apps/api/src/credentials/rotate-cli.test.ts) cover error redaction.
