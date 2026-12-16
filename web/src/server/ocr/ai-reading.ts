import "server-only";

import type { PoolClient } from "pg";
import { appendAuditEvent, LedgerRequestError } from "@/server/ledger/repository";
import { decryptSecret, encryptSecret, settingsKey } from "./settings-key";

type AiReadingMode = "manual" | "automatic";
export type AiReader = { endpoint: string; apiKey: string; model: string; instructions: string | null; mode: AiReadingMode };
type Row = {
  enabled: boolean; mode: AiReadingMode; base_url: string | null; api_key_encrypted: string | null;
  model: string | null; instructions: string | null;
};
const DEFAULTS: Row = { enabled: true, mode: "manual", base_url: null, api_key_encrypted: null, model: null, instructions: null };

/** Checks the address and returns the chat completion URL, or null when it is not usable. */
export function completionEndpoint(baseUrl: string): string | null {
  let url: URL;
  try { url = new URL(baseUrl.trim()); } catch { return null; }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) return null;
  if (url.search || url.hash || url.username || url.password) return null;
  const path = url.pathname.replace(/\/+$/, "");
  url.pathname = `${path.endsWith("/v1") ? path : `${path}/v1`}/chat/completions`;
  return url.toString();
}

function serverReader() {
  const baseUrl = process.env.LITELLM_BASE_URL?.trim();
  const apiKey = process.env.LITELLM_API_KEY?.trim();
  const model = process.env.LITELLM_VISION_MODEL?.trim();
  const endpoint = baseUrl ? completionEndpoint(baseUrl) : null;
  return endpoint && apiKey && model ? { endpoint, apiKey, model } : null;
}

async function readRow(client: PoolClient, workspaceId: string): Promise<Row> {
  const found = await client.query<Row>(
    "SELECT enabled, mode, base_url, api_key_encrypted, model, instructions FROM app.ai_reading_settings WHERE workspace_id = $1", [workspaceId],
  );
  return found.rows[0] ?? DEFAULTS;
}

/** Combines the workspace settings with the server ones. A workspace address is only used with its own key. */
function resolve(row: Row, workspaceId: string): { reader: AiReader } | { reader: null; reason: string } {
  if (!row.enabled) return { reader: null, reason: "L’agent IA est désactivé." };
  const common = { instructions: row.instructions, mode: row.mode };
  if (row.base_url && row.api_key_encrypted && row.model) {
    const key = settingsKey();
    const apiKey = key && decryptSecret(row.api_key_encrypted, workspaceId, key);
    const endpoint = completionEndpoint(row.base_url);
    if (!apiKey || !endpoint) return { reader: null, reason: "La clé enregistrée ne peut plus être lue. Saisissez-la à nouveau." };
    return { reader: { endpoint, apiKey, model: row.model, ...common } };
  }
  const server = serverReader();
  if (!server) return { reader: null, reason: "Aucun agent IA n’est configuré." };
  return { reader: { ...server, model: row.model ?? server.model, ...common } };
}

export async function resolveAiReader(client: PoolClient, workspaceId: string) {
  return resolve(await readRow(client, workspaceId), workspaceId);
}

/** What the settings page may see. Keys never leave the server. */
export async function describeAiReading(client: PoolClient, workspaceId: string) {
  const row = await readRow(client, workspaceId);
  const result = resolve(row, workspaceId);
  const server = serverReader();
  return {
    enabled: row.enabled, mode: row.mode, baseUrl: row.base_url, model: row.model, instructions: row.instructions,
    hasOwnKey: Boolean(row.api_key_encrypted), canStoreKey: settingsKey() !== null,
    server: server ? { host: new URL(server.endpoint).host, model: server.model } : null,
    available: result.reader !== null, reason: result.reader ? null : result.reason,
    effective: result.reader ? { host: new URL(result.reader.endpoint).host, model: result.reader.model } : null,
  };
}

type AiReadingInput = {
  enabled: boolean; mode: AiReadingMode; provider: "server" | "workspace";
  baseUrl: string | null; apiKey: string | null; model: string | null; instructions: string | null;
};

export async function saveAiReading(client: PoolClient, workspaceId: string, actorId: string, input: AiReadingInput) {
  const owner = await client.query<{ owner: boolean }>("SELECT app_private.is_workspace_owner($1) AS owner", [workspaceId]);
  if (!owner.rows[0].owner) throw new LedgerRequestError("Seul le propriétaire de l’espace règle l’agent IA.", 403);
  const before = await readRow(client, workspaceId);
  let baseUrl: string | null = null;
  let encrypted: string | null = null;
  if (input.provider === "workspace") {
    if (!input.baseUrl || !completionEndpoint(input.baseUrl)) throw new LedgerRequestError("L’adresse de l’agent doit commencer par https:// et ne contenir ni identifiant ni paramètre.", 422);
    if (!input.model) throw new LedgerRequestError("Indiquez le modèle à utiliser.", 422);
    baseUrl = input.baseUrl;
    if (input.apiKey) {
      const key = settingsKey();
      if (!key) throw new LedgerRequestError("Le serveur ne peut pas chiffrer de clé. Ajoutez SETTINGS_ENCRYPTION_KEY à sa configuration.", 409);
      encrypted = encryptSecret(input.apiKey, workspaceId, key);
    } else if (before.base_url === baseUrl) {
      encrypted = before.api_key_encrypted;
    }
    // A saved key belongs to the address it was typed for. A new address needs its own key.
    if (!encrypted) throw new LedgerRequestError("Saisissez la clé de cet agent.", 422);
  }
  await client.query(
    `INSERT INTO app.ai_reading_settings (workspace_id, enabled, mode, base_url, api_key_encrypted, model, instructions, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (workspace_id) DO UPDATE SET enabled = EXCLUDED.enabled, mode = EXCLUDED.mode, base_url = EXCLUDED.base_url,
       api_key_encrypted = EXCLUDED.api_key_encrypted, model = EXCLUDED.model, instructions = EXCLUDED.instructions,
       updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [workspaceId, input.enabled, input.mode, baseUrl, encrypted, input.model, input.instructions, actorId],
  );
  await appendAuditEvent(client, workspaceId, actorId, "ai_reading_settings_updated", workspaceId, {
    enabled: input.enabled, mode: input.mode, provider: input.provider, model: input.model, keyChanged: Boolean(input.apiKey),
  }, "workspace");
}
