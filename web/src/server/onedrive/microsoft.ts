import "server-only";

import { setTimeout as sleep } from "node:timers/promises";

const LOGIN = "https://login.microsoftonline.com";
const GRAPH = "https://graph.microsoft.com/v1.0";
/** The app sees only its own folder. `offline_access` gives the refresh token. */
const SCOPE = "offline_access Files.ReadWrite.AppFolder";
/** Microsoft asks for a multiple of 320 KiB. Its advice of 5 to 10 MiB suits a fast line; this one passes in time at 100 kbit/s. */
const CHUNK_BYTES = 4 * 320 * 1024;
const REQUEST_TIMEOUT_MS = 120_000;
export const COPY_ATTEMPTS = 5;
/** A longer wait asked by Microsoft pauses the copy instead of holding it. */
const MAX_WAIT_SECONDS = 60;
const PAUSE_SECONDS = 600;
const RETRYABLE = new Set([408, 429, 500, 502, 503, 504, 509]);

export type Authority = "consumers" | "organizations";
export type MicrosoftApp = { clientId: string; authority: Authority };
export type Tokens = { accessToken: string; refreshToken: string };
export type SignIn = { deviceCode: string; userCode: string; url: string; interval: number; expiresAt: string };

/**
 * `reconnect`: the owner must sign in again. `wait`: try again after `retryAfter` seconds.
 * `file`: this file only. `stop`: the whole copy. Messages are ours, never Microsoft's text.
 */
export class OneDriveError extends Error {
  constructor(message: string, readonly kind: "reconnect" | "wait" | "file" | "stop", readonly retryAfter = 0) {
    super(message);
    this.name = "OneDriveError";
  }
}

/** `oneFile`: a lasting 500 can come from the file being sent, so it must not hold the others. */
type Patience = { attempts: number; beforeAttempt?: () => Promise<void>; oneFile?: boolean };

/** Sends a request again while Microsoft is busy or unreachable, at the pace it asks for. */
async function send(url: string, init: RequestInit, { attempts, beforeAttempt, oneFile }: Patience) {
  for (let attempt = 1; ; attempt += 1) {
    await beforeAttempt?.();
    const response = await fetch(url, { ...init, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }).catch(() => null);
    if (response && !RETRYABLE.has(response.status)) return response;
    await response?.body?.cancel();
    const asked = retryAfterSeconds(response?.headers.get("retry-after"));
    if (oneFile && attempt >= attempts && response?.status === 500) throw new OneDriveError("OneDrive n’arrive pas à traiter la demande (code 500).", "file");
    if (attempt >= attempts || (asked ?? 0) > MAX_WAIT_SECONDS) {
      throw new OneDriveError(response ? "OneDrive demande de patienter." : "Le serveur n’arrive pas à joindre Microsoft.", "wait", Math.max(asked ?? 0, PAUSE_SECONDS));
    }
    await sleep((asked ?? 2 ** attempt) * 1000);
  }
}

function retryAfterSeconds(value: string | null | undefined) {
  if (!value) return null;
  const seconds = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1000);
  return Number.isFinite(seconds) ? Math.max(seconds, 0) : null;
}

async function readObject(response: Response) {
  const value: unknown = await response.json().catch(() => null);
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

async function login(app: MicrosoftApp, path: "devicecode" | "token", fields: Record<string, string>, patience: Patience) {
  const response = await send(`${LOGIN}/${app.authority}/oauth2/v2.0/${path}`, {
    method: "POST", body: new URLSearchParams({ client_id: app.clientId, ...fields }),
  }, patience);
  const body = await readObject(response);
  if (response.ok) return { body, refusal: null };
  const error = String(body.error ?? "");
  const code = Array.isArray(body.error_codes) && Number.isSafeInteger(body.error_codes[0]) ? Number(body.error_codes[0]) : null;
  return { body, refusal: { error, code } };
}

function appRefused({ error, code }: { error: string; code: number | null }) {
  const suffix = code ? ` (code Microsoft ${code})` : "";
  if (error === "invalid_client" || code === 7000218) {
    return new OneDriveError(`Microsoft refuse cette application. Dans sa page Authentification, mettez « Autoriser les flux clients publics » sur Oui${suffix}.`, "stop");
  }
  return new OneDriveError(`Microsoft ne reconnaît pas cette application pour ce type de compte. Vérifiez l’identifiant et le type de compte choisi${suffix}.`, "stop");
}

export async function requestSignIn(app: MicrosoftApp): Promise<SignIn> {
  const { body, refusal } = await login(app, "devicecode", { scope: SCOPE }, { attempts: 1 });
  if (refusal) throw appRefused(refusal);
  const { device_code: deviceCode, user_code: userCode, verification_uri: url } = body;
  if (typeof deviceCode !== "string" || typeof userCode !== "string" || typeof url !== "string" || !isMicrosoftPage(url)) {
    throw new OneDriveError("La réponse de Microsoft est illisible. Réessayez plus tard.", "stop");
  }
  const expiresIn = Number(body.expires_in) || 900;
  return { deviceCode, userCode, url, interval: Number(body.interval) || 5, expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString() };
}

function isMicrosoftPage(value: string) {
  if (!URL.canParse(value)) return false;
  const { protocol, hostname } = new URL(value);
  return protocol === "https:" && /(^|\.)(microsoft|microsoftonline|live)\.com$/.test(hostname);
}

/** Returns null while the owner has not finished signing in at Microsoft. */
export async function redeemSignIn(app: MicrosoftApp, deviceCode: string): Promise<Tokens | null> {
  const { body, refusal } = await login(app, "token", {
    grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: deviceCode,
  }, { attempts: 1 });
  if (!refusal) return readTokens(body, null);
  if (refusal.error === "authorization_pending" || refusal.error === "slow_down") return null;
  if (refusal.error === "authorization_declined" || refusal.error === "access_denied") throw new OneDriveError("L’accès a été refusé chez Microsoft. Rien n’est connecté.", "stop");
  if (refusal.error === "expired_token" || refusal.error === "bad_verification_code" || refusal.error === "invalid_grant") throw new OneDriveError("Le code a expiré. Demandez un nouveau code.", "stop");
  throw appRefused(refusal);
}

/** Microsoft gives a new refresh token each time and keeps the old one valid, so losing a race here loses nothing. */
export async function refreshTokens(app: MicrosoftApp, refreshToken: string, patience: Patience): Promise<Tokens> {
  const { body, refusal } = await login(app, "token", { grant_type: "refresh_token", refresh_token: refreshToken, scope: SCOPE }, patience);
  if (!refusal) return readTokens(body, refreshToken);
  if (["invalid_grant", "interaction_required", "consent_required"].includes(refusal.error)) {
    throw new OneDriveError("Microsoft n’accepte plus la connexion. L’accès a été retiré ou il a expiré. Reconnectez OneDrive.", "reconnect");
  }
  throw appRefused(refusal);
}

function readTokens(body: Record<string, unknown>, previousRefreshToken: string | null): Tokens {
  const refreshToken = typeof body.refresh_token === "string" ? body.refresh_token : previousRefreshToken;
  if (typeof body.access_token !== "string" || !refreshToken) throw new OneDriveError("Microsoft n’a pas donné d’accès durable. Recommencez la connexion.", "stop");
  return { accessToken: body.access_token, refreshToken };
}

/**
 * @param renew gives a new access token when Microsoft no longer accepts the current one
 */
export function openDrive(accessToken: string, renew: () => Promise<string>, patience: Patience) {
  let token = accessToken;
  const filePatience = { ...patience, oneFile: true };

  async function graph(path: string, init: RequestInit = {}, pace = patience) {
    const attempt = () => send(`${GRAPH}/me/drive/${path}`, {
      ...init, headers: { Authorization: `Bearer ${token}`, ...(init.body ? { "Content-Type": "application/json" } : {}) },
    }, pace);
    const first = await attempt();
    if (first.status !== 401) return first;
    await first.body?.cancel();
    token = await renew();
    return attempt();
  }

  /** Creates the folder on first use. Its id changes with the account and with the application. */
  async function appFolder() {
    const response = await graph("special/approot");
    const folder = await readObject(response);
    if (!response.ok || typeof folder.id !== "string") {
      const problem = refusal(response, folder);
      throw problem.kind === "file" ? new OneDriveError(`Le OneDrive de ce compte est indisponible (code ${response.status}).`, "stop") : problem;
    }
    const user = (folder.createdBy as { user?: { email?: unknown; displayName?: unknown } } | undefined)?.user;
    const label = [user?.email, user?.displayName].find((value): value is string => typeof value === "string" && value.trim() !== "");
    return { id: folder.id, accountLabel: label?.slice(0, 320) ?? null };
  }

  async function find(address: string, absent: number[]) {
    const response = await graph(`${address}?$select=id,size`);
    if (absent.includes(response.status)) { await response.body?.cancel(); return null; }
    const item = await readObject(response);
    if (!response.ok || typeof item.id !== "string") throw refusal(response, item);
    return { id: item.id, size: Number(item.size) };
  }

  /** Returns the new item id, or null when `replace` is false and the name is already used. */
  async function upload(path: string, bytes: Uint8Array, replace: boolean): Promise<string | null> {
    for (let session = 1; session <= 2; session += 1) {
      const created = await graph(`${byPath(path)}:/createUploadSession`, {
        method: "POST", body: JSON.stringify({ item: { "@microsoft.graph.conflictBehavior": replace ? "replace" : "fail" } }),
      }, filePatience);
      const { uploadUrl, ...answer } = await readObject(created);
      if (created.status === 409 && !replace) return null;
      if (!created.ok || typeof uploadUrl !== "string" || !uploadUrl.startsWith("https://")) throw refusal(created, answer);
      const result = await sendChunks(uploadUrl, bytes, filePatience);
      if (result.state === "done") return result.id;
      if (result.state === "taken" && !replace) return null;
      if (result.state === "refused") throw refusal(result.response, result.body);
    }
    throw new OneDriveError("OneDrive a interrompu l’envoi.", "file");
  }

  return {
    appFolder, upload,
    /** A file moved out of the app folder may be refused rather than not found. */
    findById: (id: string) => find(`items/${encodeURIComponent(id)}`, [403, 404]),
    findByPath: (path: string) => find(byPath(path), [404]),
  };
}

export type Drive = ReturnType<typeof openDrive>;

function byPath(path: string) {
  return `special/approot:/${path.split("/").map(encodeURIComponent).join("/")}`;
}

type Sent = { state: "done"; id: string } | { state: "taken" } | { state: "lost" } | { state: "refused"; response: Response; body: Record<string, unknown> };

/** The upload address is already authorized. Adding the token to it would make Microsoft refuse. */
async function sendChunks(uploadUrl: string, bytes: Uint8Array, patience: Patience): Promise<Sent> {
  let start = 0;
  for (let stalls = 0; stalls < 3;) {
    const end = Math.min(start + CHUNK_BYTES, bytes.byteLength);
    let response = await send(uploadUrl, {
      method: "PUT", body: new Uint8Array(bytes.subarray(start, end)), headers: { "Content-Range": `bytes ${start}-${end - 1}/${bytes.byteLength}` },
    }, patience);
    if (response.status === 416) {
      // The answer to a chunk was lost and it was sent twice. Microsoft says what it still expects.
      await response.body?.cancel();
      response = await send(uploadUrl, { method: "GET" }, patience);
    }
    if (response.status === 404) { await response.body?.cancel(); return { state: "lost" }; }
    const body = await readObject(response);
    if (response.status === 409) return { state: "taken" };
    if (!response.ok) return { state: "refused", response, body };
    if (typeof body.id === "string") return { state: "done", id: body.id };
    const expected = Array.isArray(body.nextExpectedRanges) ? Number.parseInt(String(body.nextExpectedRanges[0]), 10) : end;
    if (!Number.isSafeInteger(expected) || expected < 0 || expected >= bytes.byteLength) return { state: "lost" };
    if (expected <= start) stalls += 1;
    start = expected;
  }
  return { state: "lost" };
}

function refusal(response: Response, body: Record<string, unknown>) {
  const code = String((body.error as { code?: unknown } | undefined)?.code ?? "");
  if (response.status === 507 || code === "quotaLimitReached") return new OneDriveError("Votre OneDrive est plein. Libérez de la place, puis relancez la copie.", "stop");
  if (response.status === 401) return new OneDriveError("OneDrive n’accepte plus la connexion. Reconnectez OneDrive.", "reconnect");
  if (response.status === 403) return new OneDriveError("OneDrive refuse l’accès au dossier de l’application.", "stop");
  if (response.status === 423) return new OneDriveError("Ce fichier est ouvert dans OneDrive. Fermez-le.", "file");
  return new OneDriveError(`OneDrive a refusé ce fichier (code ${response.status}).`, "file");
}
