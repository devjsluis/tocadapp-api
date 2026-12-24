import { Router } from "express";
import { pool } from "../lib/db";
import { authMiddleware } from "../middleware/auth";
import { requireAdmin } from "../middleware/requireAdmin";

const router = Router();
router.use(authMiddleware, requireAdmin);
export async function getAdminMetrics(period: string) {
    // Each user contributes one row. The selected subscription follows the access service ordering.
    const result = await pool.query(`
      WITH base AS (
        SELECT u.id, u.created_at, u.email_verified_at,
          (to_jsonb(u)->>'is_internal')::boolean AS internal,
          s.provider, s.provider_subscription_id, s.status, s.current_period_end, s.cancel_at_period_end,
          s.price_amount, s.currency, p.billing_interval, p.interval_count,
          COALESCE(g.n, 0)::int AS gigs,
          (EXISTS (SELECT 1 FROM gigs own_gig WHERE own_gig.user_id=u.id AND own_gig.collected_amount IS NOT NULL) OR EXISTS (SELECT 1 FROM gig_earnings ge JOIN gigs member_gig ON member_gig.id=ge.gig_id WHERE ge.user_id=u.id AND member_gig.user_id <> u.id AND ge.collected_amount IS NOT NULL)) AS has_collection,
          EXISTS (SELECT 1 FROM subscription_payments sp WHERE sp.subscription_id=s.id AND sp.user_id=u.id AND sp.provider=s.provider AND sp.amount>0) AS positive_payment,
          EXISTS (SELECT 1 FROM subscriptions t WHERE t.user_id=u.id AND t.provider='TRIAL' AND t.current_period_end <= NOW()) AS trial_expired
        FROM users u
        LEFT JOIN LATERAL (SELECT * FROM subscriptions s WHERE s.user_id=u.id
          ORDER BY CASE WHEN status IN ('PENDING','ACTIVE','PAST_DUE') THEN 0 ELSE 1 END, created_at DESC, id DESC LIMIT 1) s ON TRUE
        LEFT JOIN plans p ON p.id=s.plan_id
        LEFT JOIN LATERAL (SELECT count(*) AS n FROM gigs g WHERE g.user_id=u.id) g ON TRUE
        WHERE u.deleted_at IS NULL
      ), classified AS (
        SELECT *, COALESCE(status='ACTIVE' AND current_period_end > NOW(), false) AS access,
          COALESCE(status='ACTIVE' AND current_period_end > NOW() AND provider IN ('STRIPE','APPLE','GOOGLE_PLAY') AND NOT (provider='APPLE' AND COALESCE(provider_subscription_id LIKE 'Sandbox:%', false)), false) AS paid_candidate
        FROM base
      ), daily AS (
        SELECT (created_at AT TIME ZONE 'America/Mexico_City')::date AS day, count(*)::int AS total
        FROM classified WHERE ($1::int IS NULL OR created_at >= NOW() - ($1::int * INTERVAL '1 day'))
        GROUP BY 1 ORDER BY 1
      )
      SELECT json_build_object(
        'internalFieldAvailable', EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='users' AND column_name='is_internal'),
        'total', count(*)::int, 'verified', count(*) FILTER (WHERE email_verified_at IS NOT NULL)::int,
        'internal', count(*) FILTER (WHERE internal IS TRUE)::int,
        'trial', count(*) FILTER (WHERE access AND provider='TRIAL')::int,
        'trialExpired', count(*) FILTER (WHERE trial_expired)::int,
        'manual', count(*) FILTER (WHERE access AND provider='MANUAL')::int,
        'noAccess', count(*) FILTER (WHERE NOT access)::int,
        'paidCandidates', count(*) FILTER (WHERE paid_candidate AND internal IS NOT TRUE)::int,
        'candidatesWithPayment', count(*) FILTER (WHERE paid_candidate AND internal IS NOT TRUE AND positive_payment)::int,
        'monthlyCandidates', count(*) FILTER (WHERE paid_candidate AND internal IS NOT TRUE AND billing_interval='MONTH')::int,
        'yearlyCandidates', count(*) FILTER (WHERE paid_candidate AND internal IS NOT TRUE AND billing_interval='YEAR')::int,
        'canceled', count(*) FILTER (WHERE provider IN ('STRIPE','APPLE','GOOGLE_PLAY') AND (status='CANCELED' OR cancel_at_period_end))::int,
        'activated', count(*) FILTER (WHERE gigs >= 1)::int, 'five', count(*) FILTER (WHERE gigs >= 5)::int,
        'trialActivated', count(*) FILTER (WHERE access AND provider='TRIAL' AND gigs >= 1)::int,
        'trialWithCollections', count(*) FILTER (WHERE access AND provider='TRIAL' AND has_collection)::int,
        'paidActivatedCandidates', count(*) FILTER (WHERE paid_candidate AND internal IS NOT TRUE AND gigs >= 1)::int,
        'gigTotal', COALESCE(sum(gigs),0)::int,
        'distribution', json_build_array(count(*) FILTER (WHERE gigs=0), count(*) FILTER (WHERE gigs=1), count(*) FILTER (WHERE gigs BETWEEN 2 AND 4), count(*) FILTER (WHERE gigs BETWEEN 5 AND 9), count(*) FILTER (WHERE gigs>=10)),
        'today', count(*) FILTER (WHERE (created_at AT TIME ZONE 'America/Mexico_City')::date = (NOW() AT TIME ZONE 'America/Mexico_City')::date)::int,
        'week', count(*) FILTER (WHERE (created_at AT TIME ZONE 'America/Mexico_City') >= date_trunc('week',NOW() AT TIME ZONE 'America/Mexico_City'))::int,
        'month', count(*) FILTER (WHERE (created_at AT TIME ZONE 'America/Mexico_City') >= date_trunc('month',NOW() AT TIME ZONE 'America/Mexico_City'))::int,
        'daily', COALESCE((SELECT json_agg(daily) FROM daily), '[]'::json)
      ) AS data FROM classified`, [period === "all" ? null : Number(period)]);
    return result.rows[0].data;
}
router.get("/trial-collections", async (_req, res) => {
  try {
    const result = await pool.query(`
      WITH trial_users AS (
        SELECT u.id, u.name, u.email
        FROM users u
        JOIN LATERAL (SELECT * FROM subscriptions s WHERE s.user_id=u.id
          ORDER BY CASE WHEN status IN ('PENDING','ACTIVE','PAST_DUE') THEN 0 ELSE 1 END, created_at DESC, id DESC LIMIT 1) s ON TRUE
        WHERE u.deleted_at IS NULL AND s.status='ACTIVE' AND s.current_period_end > NOW() AND s.provider='TRIAL'
      ), collections AS (
        SELECT g.user_id, g.id AS gig_id FROM gigs g WHERE g.collected_amount IS NOT NULL
        UNION ALL
        SELECT ge.user_id, ge.gig_id FROM gig_earnings ge JOIN gigs g ON g.id=ge.gig_id
        WHERE ge.collected_amount IS NOT NULL AND g.user_id <> ge.user_id
      )
      SELECT u.id, u.name, u.email, count(c.gig_id)::int AS collections
      FROM trial_users u LEFT JOIN collections c ON c.user_id=u.id
      GROUP BY u.id, u.name, u.email ORDER BY collections DESC, u.name, u.id`);
    return res.json({ users: result.rows });
  } catch (error) {
    console.error("Trial collections metrics error", error);
    return res.status(500).json({ error: "No fue posible calcular los cobros de usuarios en prueba" });
  }
});
router.get("/", async (req, res) => {
  const period = String(req.query.period ?? "30");
  if (!["7", "30", "90", "all"].includes(period)) return res.status(400).json({ error: "Periodo invalido" });
  try {
    return res.json(await getAdminMetrics(period));
  } catch (error) {
    console.error("Admin metrics error", error);
    return res.status(500).json({ error: "No fue posible calcular las métricas" });
  }
});
export default router;
