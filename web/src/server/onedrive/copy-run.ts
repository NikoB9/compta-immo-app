import "server-only";

import { getDatabasePool } from "@/server/db/pool";
import { withActor } from "@/server/db/actor-transaction";
import { settingsKey } from "@/server/ocr/settings-key";
import { distinctPath } from "../../../../packages/domain/src/storage-names.js";
import { announceFiles, claimRun, finishRun, pauseRun, readAccess, recordFile, renewLease, RunLostError, storeRefreshToken, type Run } from "./connection";
import { planCopy, sha256Hex, type PlannedFile } from "./copy-plan";
import { readSignedMandate, renderSignedMandate } from "./mandate-file";
import { COPY_ATTEMPTS, OneDriveError, openDrive, refreshTokens, type Drive } from "./microsoft";
import { readStoredDocument } from "./stored-document";

const TIMER_MS = 5 * 60 * 1000;
const REPORTED_FAILURES = 5;

/**
 * Copies one file at a time. Everything a restart needs is in the database: the lease says the run is alive,
 * and each file is recorded as soon as OneDrive has it. No connection is held while the network works.
 */
export async function runCopy(run: Run): Promise<void> {
  try {
    const drive = await connect(run);
    const files = await withActor(run.actorId, (client) => planCopy(client, run.workspaceId));
    await announceFiles(run, files.length);
    const failures: string[] = [];
    for (const file of files) {
      try {
        await recordFile(run, { key: file.key, ...await deliver(run, drive, file) });
      } catch (error) {
        if (!(error instanceof OneDriveError) || error.kind !== "file") throw error;
        failures.push(`${file.path} : ${error.message}`);
      }
    }
    const hidden = failures.length - REPORTED_FAILURES;
    const report = [...failures.slice(0, REPORTED_FAILURES), ...(hidden > 0 ? [`et ${hidden} autre${hidden > 1 ? "s" : ""}.`] : [])].join("\n");
    await finishRun(run, failures.length ? "partial" : "completed", report || null, failures.length);
  } catch (error) {
    await stop(run, error).catch(() => undefined);
  }
}

async function stop(run: Run, error: unknown) {
  if (error instanceof RunLostError) return;
  if (error instanceof OneDriveError) {
    if (error.kind === "wait") return pauseRun(run, error.retryAfter, error.message);
    return finishRun(run, error.kind === "reconnect" ? "reconnect" : "failed", error.message, 0);
  }
  console.error("OneDrive copy failed.", error instanceof Error ? error.name : "");
  await finishRun(run, "failed", "La copie s’est arrêtée sur une erreur du serveur. Les fichiers déjà copiés restent en place.", 0);
}

async function connect(run: Run) {
  const patience = { attempts: COPY_ATTEMPTS, beforeAttempt: () => renewLease(run) };
  async function renew() {
    const { app, refreshToken } = await readAccess(run);
    const tokens = await refreshTokens(app, refreshToken, patience);
    if (tokens.refreshToken !== refreshToken) await storeRefreshToken(run, tokens.refreshToken);
    return tokens.accessToken;
  }
  return openDrive(await renew(), renew, patience);
}

/** Puts one file in OneDrive without ever touching a file that was already there, except the yearly ledger. */
async function deliver(run: Run, drive: Drive, file: PlannedFile) {
  if (file.known && await drive.findById(file.known.remoteId)) return { path: file.path, ...file.known, sent: false };
  const bytes = await readContent(run, file);
  const sha256 = sha256Hex(bytes);
  const replace = file.content.kind === "ledger";
  for (const path of [file.path, distinctPath(file.path, file.distinctId)]) {
    const remoteId = await drive.upload(path, bytes, replace);
    if (remoteId) return { path, remoteId, sha256, sent: true };
    // A copy stopped between the upload and its record left this same file behind.
    const present = await drive.findByPath(path);
    if (present?.size === bytes.byteLength) return { path, remoteId: present.id, sha256, sent: false };
  }
  throw new OneDriveError("Un autre fichier porte déjà ce nom dans OneDrive.", "file");
}

async function readContent(run: Run, { content }: PlannedFile): Promise<Uint8Array> {
  if (content.kind === "unusable") throw new OneDriveError(content.reason, "file");
  if (content.kind === "ledger") return content.bytes;
  if (content.kind === "document") return readStoredDocument(content);
  return renderSignedMandate(await withActor(run.actorId, (client) => readSignedMandate(client, run.workspaceId, content.mandateId)));
}

/** Starts the daily copies and takes up the ones that a restart interrupted. */
async function runDueCopies() {
  const due = await getDatabasePool().query<{ workspace_id: string; owner_id: string }>("SELECT workspace_id, owner_id FROM app_private.due_external_storage_runs()");
  for (const { workspace_id: workspaceId, owner_id: ownerId } of due.rows) {
    const run = await withActor(ownerId, (client) => claimRun(client, workspaceId, ownerId));
    if (run) await runCopy(run);
  }
}

export function startCopyTimer() {
  if (!process.env.DATABASE_URL || !settingsKey()) return;
  setInterval(() => void runDueCopies().catch(() => console.error("OneDrive copies could not be checked.")), TIMER_MS).unref();
}
