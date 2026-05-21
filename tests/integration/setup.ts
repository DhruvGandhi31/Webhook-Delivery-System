import { GenericContainer, StartedTestContainer, Wait } from "testcontainers";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

export interface TestInfra {
  pgContainer: StartedTestContainer;
  redisContainer: StartedTestContainer;
  databaseUrl: string;
  redisHost: string;
  redisPort: number;
  teardown: () => Promise<void>;
}

export async function startInfra(): Promise<TestInfra> {
  const pgContainer = await new GenericContainer("postgres:16-alpine")
    .withEnvironment({
      POSTGRES_USER: "webhook",
      POSTGRES_PASSWORD: "webhook",
      POSTGRES_DB: "webhook",
    })
    .withExposedPorts(5432)
    .withWaitStrategy(Wait.forLogMessage(/database system is ready to accept connections/, 2))
    .start();

  const redisContainer = await new GenericContainer("redis:7-alpine")
    .withExposedPorts(6379)
    .withWaitStrategy(Wait.forLogMessage(/Ready to accept connections/))
    .start();

  const databaseUrl = `postgres://webhook:webhook@${pgContainer.getHost()}:${pgContainer.getMappedPort(5432)}/webhook`;
  const redisHost = redisContainer.getHost();
  const redisPort = redisContainer.getMappedPort(6379);

  process.env.DATABASE_URL = databaseUrl;
  process.env.REDIS_HOST = redisHost;
  process.env.REDIS_PORT = String(redisPort);
  process.env.WORKER_CONCURRENCY = "5";
  process.env.DELIVERY_TIMEOUT_MS = "3000";
  process.env.LOG_LEVEL = "warn";
  // Fixed test key, never used elsewhere.
  process.env.SECRETS_ENCRYPTION_KEY =
    "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";
  // Tests target 127.0.0.1 subscribers.
  process.env.ALLOW_PRIVATE_DELIVERY_URLS = "true";

  // Apply migrations directly via pg (avoids depending on the compiled migrate.ts).
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: databaseUrl });
  const dir = path.join(__dirname, "..", "..", "src", "db", "migrations");
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  for (const f of files) {
    const sql = readFileSync(path.join(dir, f), "utf8");
    await pool.query(sql);
  }
  await pool.end();

  return {
    pgContainer,
    redisContainer,
    databaseUrl,
    redisHost,
    redisPort,
    teardown: async () => {
      await pgContainer.stop().catch(() => undefined);
      await redisContainer.stop().catch(() => undefined);
    },
  };
}
