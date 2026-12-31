import {
  accountingRouter,
  adminAccountingRouter,
} from "./routes/accounting.routes";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import swaggerUi from "swagger-ui-express";
import { swaggerSpec } from "./swagger";
import gigsRoutes from "./routes/gigs.routes";
import usersRoutes from "./routes/users.routes";
import placesRoutes from "./routes/places.routes";
import musiciansRoutes from "./routes/musicians.routes";
import bandsRoutes from "./routes/bands.routes";
import expensesRoutes from "./routes/expenses.routes";
import subscriptionsRoutes from "./routes/subscriptions.routes";
import { authMiddleware } from "./middleware/auth";
import adminSubscriptionsRoutes from "./routes/adminSubscriptions.routes";
import adminMetricsRoutes from "./routes/adminMetrics.routes";
import financialMovementsRoutes from "./routes/financialMovements.routes";
import stripeWebhookRoutes from "./routes/stripeWebhook.routes";
import googlePlayWebhookRoutes from "./routes/googlePlayWebhook.routes";

import {
  appleSubscriptionsRouter,
  appleNotificationsRouter,
} from "./routes/appleSubscriptions.routes";
const app = express();

app.disable("x-powered-by");
app.use(helmet());

const isProduction = process.env.NODE_ENV === "production";

const allowedOrigins = [
  "https://tocadapp.com",
  "https://www.tocadapp.com",
  "http://localhost:8081",
  ...(!isProduction
    ? [
        "http://localhost:3000",
        "http://localhost:4000",
        "http://localhost:8081",
      ]
    : []),
];

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
      } else {
        callback(new Error("No permitido por CORS"));
      }
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH"],
    allowedHeaders: ["Content-Type", "Authorization"],
  }),
);

app.use(
  "/webhooks/stripe",
  express.raw({ type: "application/json" }),
  stripeWebhookRoutes,
);

app.use(express.json());
app.use("/accounting", accountingRouter);
app.use("/admin/accounting", adminAccountingRouter);
app.use("/subscriptions/apple", appleSubscriptionsRouter);
app.use("/webhooks/apple", appleNotificationsRouter);

app.use("/webhooks/google-play", googlePlayWebhookRoutes);

app.get("/", (_req, res) => {
  res.json({ message: "TocadApp API is running" });
});

if (!isProduction) {
  app.use(
    "/api-docs",
    swaggerUi.serve,
    swaggerUi.setup(swaggerSpec, {
      customSiteTitle: "TocadApp API Docs",
      customCss: `
        .swagger-ui .topbar { background-color: #18181b; }
        .swagger-ui .topbar .download-url-wrapper { display: none; }
        .swagger-ui .info .title { color: #a855f7; }
      `,
      swaggerOptions: {
        docExpansion: "list",
        filter: true,
        showExtensions: true,
      },
    }),
  );

  app.get("/api-docs.json", (_req, res) => {
    res.json(swaggerSpec);
  });
}

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.use("/gigs", authMiddleware, gigsRoutes);
app.use("/places", placesRoutes);
app.use("/musicians", authMiddleware, musiciansRoutes);
app.use("/expenses", authMiddleware, expensesRoutes);
app.use("/financial-movements", authMiddleware, financialMovementsRoutes);
app.use("/users", usersRoutes);
app.use("/subscriptions", subscriptionsRoutes);
app.use("/admin/subscriptions", adminSubscriptionsRoutes);
app.use("/admin/metrics", adminMetricsRoutes);
app.use("/bands", bandsRoutes);

export default app;
