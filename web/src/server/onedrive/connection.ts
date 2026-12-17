import "server-only";

import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { withActor } from "@/server/db/actor-transaction";
import { appendAuditEvent, LedgerRequestError } from "@/server/ledger/repository";
import { decryptSecret, encryptSecret, settingsKey } from "@/server/ocr/settings-key";
import { OneDriveError, openDrive, redeemSignIn, refreshTokens, requestSignIn, type MicrosoftApp, type SignIn } from "./microsoft";

export type CopyMode = "manual" | "daily";
export type Outcome = "completed" | "partial" | "failed" | "reconnect";
/** The run that holds the workspace. Every write of a copy checks it, so a copy that lost its turn changes nothing. */
export type Run = { workspaceId: string; actorId: string; runId: string; folderId: string };

/** Longer than one request and the longest wait before it, see `microsoft.ts`. */
const LEASE = "interval '4 minutes'";
/** Longer than one request. A check cut short by a restart is done again after it. */
const CHECK_MS = 130_000;
const ACCEPTED_MS = 60 * 60 * 1000;

type Row = {
  client_id: string | null; authority: MicrosoftApp["authority"] | null; account_label: string | null; folder_id: string | null;
  refresh_token_encrypted: string | null; sign_in_encrypted: string | null; mode: CopyMode;
  run_id: string | null; running: boolean | null; run_started_at: Date | null; run_finished_at: Date | null;
  run_outcome: Outcome | null; run_message: string | null; files_planned: number; files_sent: number; files_failed: number;
};
/** `refreshToken`: the owner has accepted, and only the folder is still to be found. */
type PendingSignIn = SignIn & { app: MicrosoftApp; checkingUntil?: number; refreshToken?: string };

const secretContext = (workspaceId: string) => `onedrive:${workspaceId}`;

function requireKey() {
  const key = settingsKey();
  if (!key) throw new LedgerRequestError("Le serveur ne peut pas chiffrer la connexion. Ajoutez SETTINGS_ENCRYPTION_KEY à sa configuration.", 409);
  return key;
}

function seal(secret: string, workspaceId: string) {
  return encryptSecret(secret, secretContext(workspaceId), requireKey());
}

function unseal(stored: string | null, workspaceId: string) {
  const key = settingsKey();
  return stored && key ? decryptSecret(stored, secretContext(workspaceId), key) : null;
}

function readSignIn(row: Row | undefined, workspaceId: string): PendingSignIn | null {
  const text = unseal(row?.sign_in_encrypted ?? null, workspaceId);
  const signIn = text ? JSON.parse(text) as PendingSignIn : null;
  return signIn && Date.parse(signIn.expiresAt) > Date.now() ? signIn : null;
}

async function readRow(client: PoolClient, workspaceId: string): Promise<Row | undefined> {
  const found = await client.query<Row>(
    `SELECT client_id, authority, account_label, folder_id, refresh_token_encrypted, sign_in_encrypted, mode, run_id,
            run_lease_until > now() AS running, run_started_at, run_finished_at, run_outcome, run_message, files_planned, files_sent, files_failed
     FROM app.external_storage_connection WHERE workspace_id = $1`, [workspaceId],
  );
  return found.rows[0];
}

export async function requireStorageOwner(client: PoolClient, workspaceId: string) {
  const owner = await client.query<{ owner: boolean }>("SELECT app_private.is_workspace_owner($1) AS owner", [workspaceId]);
  if (!owner.rows[0].owner) throw new LedgerRequestError("Seul le propriétaire de l’espace règle la copie vers OneDrive.", 403);
}

/** What the settings page may see. Tokens and the device code never leave the server. */
export async function describeConnection(client: PoolClient, workspaceId: string) {
  const row = await readRow(client, workspaceId);
  const signIn = readSignIn(row, workspaceId);
  const copied = await client.query<{ count: number }>("SELECT count(*)::int AS count FROM app.external_storage_item WHERE workspace_id = $1", [workspaceId]);
  return {
    canConnect: settingsKey() !== null,
    connected: Boolean(row?.refresh_token_encrypted),
    clientId: row?.client_id ?? null, authority: row?.authority ?? null, accountLabel: row?.account_label ?? null,
    mode: row?.mode ?? "manual",
    signIn: signIn ? { userCode: signIn.userCode, url: signIn.url, interval: signIn.interval, expiresAt: signIn.expiresAt, accepted: Boolean(signIn.refreshToken) } : null,
    copiedFiles: copied.rows[0].count,
    run: row?.run_started_at ? {
      state: row.run_id ? (row.running ? "running" as const : "interrupted" as const) : "finished" as const,
      startedAt: row.run_started_at, finishedAt: row.run_finished_at, outcome: row.run_outcome, message: row.run_message,
      planned: row.files_planned, sent: row.files_sent, failed: row.files_failed,
    } : null,
  };
}

export type ConnectionDescription = Awaited<ReturnType<typeof describeConnection>>;

export async function beginSignIn(actorId: string, workspaceId: string, app: MicrosoftApp) {
  requireKey();
  const signIn: PendingSignIn = { ...await requestSignIn(app), app };
  await withActor(actorId, (client) => client.query(
    `INSERT INTO app.external_storage_connection (workspace_id, sign_in_encrypted) VALUES ($1, $2)
     ON CONFLICT (workspace_id) DO UPDATE SET sign_in_encrypted = EXCLUDED.sign_in_encrypted`,
    [workspaceId, seal(JSON.stringify(signIn), workspaceId)],
  ));
}

/**
 * Asks Microsoft once whether the owner has finished. Does nothing while they have not.
 * The code works only once, so one check at a time uses it and its refresh token is kept before anything else can fail.
 */
export async function checkSignIn(actorId: string, workspaceId: string) {
  const row = await withActor(actorId, (client) => readRow(client, workspaceId));
  const signIn = readSignIn(row, workspaceId);
  if (!row || !signIn || (signIn.checkingUntil ?? 0) > Date.now()) return;

  let stored = row.sign_in_encrypted;
  /** Fails when a new code or a disconnection got there first. */
  async function keep(next: PendingSignIn | null) {
    const sealed = next && seal(JSON.stringify(next), workspaceId);
    const kept = await withActor(actorId, (client) => replaceSignIn(client, workspaceId, stored, sealed));
    if (kept) stored = sealed;
    return kept;
  }

  let pending = signIn;
  if (!await keep({ ...pending, checkingUntil: Date.now() + CHECK_MS })) return;
  try {
    const tokens = pending.refreshToken
      ? await refreshTokens(pending.app, pending.refreshToken, { attempts: 1 })
      : await redeemSignIn(pending.app, pending.deviceCode);
    if (!tokens) {
      await keep(pending);
      return;
    }
    pending = { ...pending, refreshToken: tokens.refreshToken, expiresAt: new Date(Date.now() + ACCEPTED_MS).toISOString() };
    if (!await keep({ ...pending, checkingUntil: Date.now() + CHECK_MS })) return;
    const drive = openDrive(tokens.accessToken, async () => { throw new OneDriveError("OneDrive refuse l’accès au dossier de l’application.", "stop"); }, { attempts: 1 });
    const folder = await drive.appFolder();
    await withActor(actorId, async (client) => {
      if (!await replaceSignIn(client, workspaceId, stored, null)) return;
      if (folder.id !== row.folder_id) await client.query("DELETE FROM app.external_storage_item WHERE workspace_id = $1", [workspaceId]);
      await client.query(
        `UPDATE app.external_storage_connection SET client_id = $2, authority = $3, account_label = $4, folder_id = $5, refresh_token_encrypted = $6,
           run_id = NULL, run_lease_until = NULL, run_outcome = NULL, run_message = NULL, run_started_at = NULL, run_finished_at = NULL
         WHERE workspace_id = $1`,
        [workspaceId, pending.app.clientId, pending.app.authority, folder.accountLabel, folder.id, seal(tokens.refreshToken, workspaceId)],
      );
      await appendAuditEvent(client, workspaceId, actorId, "onedrive_connected", workspaceId, { authority: pending.app.authority, newFolder: folder.id !== row.folder_id }, "workspace");
    });
  } catch (error) {
    if (error instanceof OneDriveError && error.kind === "wait") {
      await keep(pending);
      return;
    }
    if (await keep(null)) throw error;
  }
}

async function replaceSignIn(client: PoolClient, workspaceId: string, before: string | null, after: string | null) {
  const replaced = await client.query("UPDATE app.external_storage_connection SET sign_in_encrypted = $3 WHERE workspace_id = $1 AND sign_in_encrypted = $2", [workspaceId, before, after]);
  return replaced.rowCount === 1;
}

export async function saveMode(client: PoolClient, workspaceId: string, actorId: string, mode: CopyMode) {
  const saved = await client.query("UPDATE app.external_storage_connection SET mode = $2 WHERE workspace_id = $1 AND refresh_token_encrypted IS NOT NULL", [workspaceId, mode]);
  if (!saved.rowCount) throw new LedgerRequestError("Connectez d’abord OneDrive.", 409);
  await appendAuditEvent(client, workspaceId, actorId, "onedrive_mode_updated", workspaceId, { mode }, "workspace");
}

/** Forgets the access here. The files stay in OneDrive, and what was copied stays known for a later reconnection. */
export async function disconnect(client: PoolClient, workspaceId: string, actorId: string) {
  const forgotten = await client.query(
    `UPDATE app.external_storage_connection SET refresh_token_encrypted = NULL, sign_in_encrypted = NULL, account_label = NULL, mode = 'manual', run_id = NULL, run_lease_until = NULL
     WHERE workspace_id = $1`, [workspaceId],
  );
  if (forgotten.rowCount) await appendAuditEvent(client, workspaceId, actorId, "onedrive_disconnected", workspaceId, {}, "workspace");
}

/** Takes the workspace for one copy, or returns null when another one holds it. An interrupted copy keeps its start and its count. */
export async function claimRun(client: PoolClient, workspaceId: string, actorId: string): Promise<Run | null> {
  const runId = randomUUID();
  const claimed = await client.query<{ folder_id: string }>(
    `UPDATE app.external_storage_connection SET run_id = $2, run_lease_until = now() + ${LEASE}, run_finished_at = NULL, run_outcome = NULL, run_message = NULL, files_failed = 0,
       run_started_at = CASE WHEN run_id IS NOT NULL AND run_started_at > now() - interval '24 hours' THEN run_started_at ELSE now() END,
       files_sent = CASE WHEN run_id IS NOT NULL AND run_started_at > now() - interval '24 hours' THEN files_sent ELSE 0 END,
       files_planned = 0
     WHERE workspace_id = $1 AND refresh_token_encrypted IS NOT NULL AND (run_id IS NULL OR run_lease_until < now())
     RETURNING folder_id`, [workspaceId, runId],
  );
  return claimed.rows[0] ? { workspaceId, actorId, runId, folderId: claimed.rows[0].folder_id } : null;
}

export class RunLostError extends Error {}

/** Writes to the connection only while this run still holds it. */
async function holding(client: PoolClient, run: Run, assignments: string, values: unknown[] = []) {
  const held = await client.query(
    `UPDATE app.external_storage_connection SET ${assignments} WHERE workspace_id = $1 AND run_id = $2`, [run.workspaceId, run.runId, ...values],
  );
  if (!held.rowCount) throw new RunLostError();
}

export const renewLease = (run: Run) => withActor(run.actorId, (client) => holding(client, run, `run_lease_until = now() + ${LEASE}`));

export async function readAccess(run: Run) {
  const row = await withActor(run.actorId, (client) => readRow(client, run.workspaceId));
  if (row?.run_id !== run.runId || !row.client_id || !row.authority) throw new RunLostError();
  const refreshToken = unseal(row.refresh_token_encrypted, run.workspaceId);
  if (!refreshToken) throw new OneDriveError("La connexion enregistrée ne peut plus être lue. Reconnectez OneDrive.", "reconnect");
  return { app: { clientId: row.client_id, authority: row.authority }, refreshToken };
}

export const storeRefreshToken = (run: Run, refreshToken: string) => withActor(run.actorId, (client) =>
  holding(client, run, "refresh_token_encrypted = $3", [seal(refreshToken, run.workspaceId)]));

export const announceFiles = (run: Run, count: number) => withActor(run.actorId, (client) => holding(client, run, "files_planned = files_sent + $3", [count]));

type CopiedFile = { key: string; path: string; remoteId: string; sha256: string; sent: boolean };

/** A file that reached OneDrive is recorded even when the run has just lost its turn, so it is not sent again. Not if another account was connected meanwhile. */
export async function recordFile(run: Run, file: CopiedFile) {
  await withActor(run.actorId, (client) => client.query(
    `INSERT INTO app.external_storage_item (workspace_id, item_key, path, remote_item_id, sha256)
     SELECT workspace_id, $2, $3, $4, $5 FROM app.external_storage_connection WHERE workspace_id = $1 AND folder_id = $7
     ON CONFLICT (workspace_id, item_key) DO UPDATE SET path = EXCLUDED.path, remote_item_id = EXCLUDED.remote_item_id, sha256 = EXCLUDED.sha256,
       copied_at = CASE WHEN $6 THEN now() ELSE external_storage_item.copied_at END, needs_check = false`,
    [run.workspaceId, file.key, file.path, file.remoteId, file.sha256, file.sent, run.folderId],
  ));
  await withActor(run.actorId, (client) => holding(client, run, file.sent ? "files_sent = files_sent + 1" : "files_planned = files_planned - 1"));
}

/** The server timer takes the copy up again once the lease has passed. */
export const pauseRun = (run: Run, seconds: number, message: string) => withActor(run.actorId, (client) =>
  holding(client, run, "run_lease_until = now() + make_interval(secs => $3), run_message = $4", [seconds, message]));

export async function finishRun(run: Run, outcome: Outcome, message: string | null, failed: number) {
  await withActor(run.actorId, async (client) => {
    await holding(client, run,
      `run_id = NULL, run_lease_until = NULL, run_finished_at = now(), run_outcome = $3, run_message = $4, files_failed = $5${outcome === "reconnect" ? ", refresh_token_encrypted = NULL" : ""}`,
      [outcome, message?.slice(0, 2000) ?? null, failed]);
    const { files_sent: sent } = (await readRow(client, run.workspaceId))!;
    await appendAuditEvent(client, run.workspaceId, run.actorId, "onedrive_copy_finished", run.workspaceId, { outcome, sent, failed }, "workspace");
  });
}

/** The next copy looks for each copied file in OneDrive and sends again the ones that are gone. */
export async function checkCopiedFiles(client: PoolClient, workspaceId: string) {
  await client.query("UPDATE app.external_storage_item SET needs_check = true WHERE workspace_id = $1", [workspaceId]);
}
