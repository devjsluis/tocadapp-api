import { captureDailyMetrics } from "../services/adminMetricsSnapshot.service";
import { pool } from "../lib/db";

// Deliberately opt-in: never runs as part of API startup or migrations.
async function main() {
  if (!process.argv.includes("--capture-today")) throw new Error("Pass --capture-today to capture current-day metrics");
  const result = await captureDailyMetrics();
  console.log(result.inserted ? "Snapshot created" : "Snapshot already exists");
}
main().catch(error => { console.error("Snapshot failed", error); process.exitCode = 1; }).finally(() => pool.end());
