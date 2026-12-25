import { Pool as NeonPool, neonConfig } from "@neondatabase/serverless";
import { drizzle as neonDrizzle } from "drizzle-orm/neon-serverless";
import { drizzle as pgDrizzle } from "drizzle-orm/node-postgres";
import { Pool as PgPool } from "pg";
import { WebSocket } from "ws";
import { getConnectionString, shouldUseNeon } from "@/lib/db/driver";
import * as schema from "@/lib/db/schema";
import { getSslOptions, stripPgSslParams } from "@/lib/db/ssl";
import { getErrorFields, log } from "@/lib/logger";

function parseIntEnv(name: string, fallback: number, min = 0): number {
  const raw = process.env[name];
  if (!raw) return fallback;

  const value = Number.parseInt(raw, 10);
  if (Number.isNaN(value) || value < min) return fallback;

  return value;
}

const connectionString = getConnectionString();

function createDb() {
  if (!connectionString) {
    throw new Error(
      [
        "[db] Missing DATABASE_URL / POSTGRES_URL.",
        "Set DATABASE_URL in Vercel > Project > Settings > Environment Variables (or POSTGRES_URL if that is the name you already use).",
        "The database client is created at import time, so the app cannot start until this value is configured."
      ].join("\n")
    );
  }

  const useNeon = shouldUseNeon(connectionString);

  if (useNeon) {
    neonConfig.webSocketConstructor = WebSocket;
    const pool = new NeonPool({
      connectionString,
      max: parseIntEnv("DATABASE_POOL_MAX", 5, 1),
      idleTimeoutMillis: parseIntEnv("DATABASE_POOL_IDLE_TIMEOUT_MS", 10_000, 0),
      connectionTimeoutMillis: parseIntEnv("DATABASE_POOL_CONNECTION_TIMEOUT_MS", 5_000, 0),
      maxUses: parseIntEnv("DATABASE_POOL_MAX_USES", 7_500, 0)
    });
    pool.on("error", (error: unknown) => {
      log("error", "db.pool.error", getErrorFields(error));
    });
    return neonDrizzle(pool, { schema });
  }

  const sslOptions = getSslOptions();
  const pgConnectionString = sslOptions ? stripPgSslParams(connectionString) : connectionString;

  const pool = new PgPool({
    connectionString: pgConnectionString,
    ssl: sslOptions,
    max: parseIntEnv("DATABASE_POOL_MAX", 5, 1),
    idleTimeoutMillis: parseIntEnv("DATABASE_POOL_IDLE_TIMEOUT_MS", 10_000, 0),
    connectionTimeoutMillis: parseIntEnv("DATABASE_POOL_CONNECTION_TIMEOUT_MS", 5_000, 0),
    maxUses: parseIntEnv("DATABASE_POOL_MAX_USES", 7_500, 0)
  });
  pool.on("error", (error: unknown) => {
    log("error", "db.pool.error", getErrorFields(error));
  });

  return pgDrizzle(pool, { schema });
}

export const db = createDb();
