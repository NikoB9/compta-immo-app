import "server-only";

import type { PoolClient } from "pg";
import { withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { errorResponse } from "@/server/http/json-route";
import { LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";
import { AGENT_FAILURE } from "@/server/ocr/ai-reading";
import { requireStorageOwner } from "./connection";
import { OneDriveError } from "./microsoft";

/** Runs a short transaction as the owner of the workspace. Calls to Microsoft happen outside it. */
export function asStorageOwner<T>(request: Request, requestedWorkspaceId: unknown, operation: (client: PoolClient, workspaceId: string, actorId: string) => Promise<T>) {
  return withAuthenticatedActor(request, async (client, _identity, actorId) => {
    const workspaceId = await requireOwnedWorkspace(client, requestedWorkspaceId);
    await requireStorageOwner(client, workspaceId);
    return operation(client, workspaceId, actorId);
  });
}

export function storageErrorResponse(error: unknown, fallback: string) {
  return errorResponse(error instanceof OneDriveError ? new LedgerRequestError(error.message, AGENT_FAILURE) : error, fallback);
}
