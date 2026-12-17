import { connection } from "next/server";
import { getDatabasePool } from "@/server/db/pool";
import { assertScannerAnswers } from "@/server/documents/clamav-scanner";
import { assertPrivateStorageIsUsable } from "@/server/documents/private-store";
import { logFailure } from "@/server/http/log-failure";

export const runtime = "nodejs";
const CHECK_TIMEOUT_MS = 4_000;

/** Reachable without an Access identity, so it only says which part works. */
export async function GET() {
  await connection();
  const [database, documents, scanner] = await Promise.all([
    check("database", () => getDatabasePool().query("SELECT 1")),
    check("documents", assertPrivateStorageIsUsable),
    check("scanner", assertScannerAnswers),
  ]);
  // Without the scanner, people can still read everything. Only new files are refused.
  const usable = database === "ok" && documents === "ok";
  return Response.json({ database, documents, scanner }, { status: usable ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}

async function check(part: string, task: () => Promise<unknown>): Promise<"ok" | "ko"> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new DOMException("Health check timed out.", "TimeoutError")), CHECK_TIMEOUT_MS);
  });
  try {
    await Promise.race([task(), timeout]);
    return "ok";
  } catch (error) {
    logFailure(`Health check failed: ${part}.`, error);
    return "ko";
  } finally {
    clearTimeout(timer);
  }
}
