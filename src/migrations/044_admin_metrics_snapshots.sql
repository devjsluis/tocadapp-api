BEGIN;
CREATE TABLE IF NOT EXISTS admin_metrics_daily_snapshots (
  snapshot_date DATE NOT NULL,
  timezone TEXT NOT NULL,
  metric_version INTEGER NOT NULL CHECK (metric_version > 0),
  captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  PRIMARY KEY (snapshot_date, timezone, metric_version)
);
COMMIT;
