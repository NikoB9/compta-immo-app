import "server-only";

import type { PoolClient } from "pg";
import { getDatabasePool } from "./pool";

/**
 * Runs a short transaction as a person who is not behind the current request.
 * Work that outlives a request uses it between network calls, so no connection stays taken.
 */
export async function withActor<T>(actorId: string, operation: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getDatabasePool().connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.actor_user_id', $1, true)", [actorId]);
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
