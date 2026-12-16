import { pool } from "../lib/db";
import { getAdminMetrics } from "../routes/adminMetrics.routes";

// Immutable first capture of the current local day; retries and concurrent workers do not overwrite it.
export async function captureDailyMetrics() {
  const metrics = await getAdminMetrics("7");
  const { daily: _daily, ...aggregate } = metrics;
  const payload = { metrics: aggregate, commercialStatus: "unavailable", version: 1 };
  const result = await pool.query(`INSERT INTO admin_metrics_daily_snapshots
    (snapshot_date, timezone, metric_version, payload)
    VALUES ((NOW() AT TIME ZONE 'America/Mexico_City')::date, 'America/Mexico_City', 1, $1::jsonb)
    ON CONFLICT (snapshot_date, timezone, metric_version) DO NOTHING RETURNING snapshot_date`, [JSON.stringify(payload)]);
  return { inserted: result.rowCount === 1 };
}
