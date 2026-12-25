import "dotenv/config";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import rateLimit from "express-rate-limit";
import mongoose from "mongoose";
import { z } from "zod";
import "./models";
import authRoutes from "./routes/auth";
import candidateRoutes from "./routes/candidates";
import organizationRoutes from "./routes/organization";
import teamRoutes from "./routes/team";
import integrationRoutes from "./routes/integrations";
import billingRoutes from "./routes/billing";
import interviewRoutes from "./routes/interviews";
import requirementRoutes from "./routes/requirements";
import screeningFormRoutes from "./routes/screening-forms";
import clientRoutes from "./routes/clients";

const app = express();
const port = Number(process.env.API_PORT || 4000);
const env = z.object({ JWT_ACCESS_SECRET: z.string().min(32), MONGODB_URI: z.string().min(1) }).safeParse(process.env);
app.disable("x-powered-by");
app.use(helmet());
app.use(cors({ origin: process.env.WEB_ORIGIN || "http://localhost:3000", credentials: true }));
app.use(express.json({ limit: "1mb" }));
app.use(cookieParser());
app.use("/api", rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: "draft-7", legacyHeaders: false }));
app.use("/api/auth", rateLimit({ windowMs: 15 * 60_000, limit: 10, standardHeaders: "draft-7", legacyHeaders: false }));
app.get("/api/health", (_req, res) => res.json({ status: "ok", service: "recruitbook-api", database: mongoose.connection.readyState === 1 ? "connected" : "disconnected" }));
app.use("/api", (req, res, next) => {
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method) && req.get("origin") && req.get("origin") !== (process.env.WEB_ORIGIN || "http://localhost:3000")) { res.status(403).json({ error: { code: "INVALID_ORIGIN", message: "Request origin is not allowed." } }); return; }
  next();
});
app.use("/api/auth", authRoutes);
app.use("/api/candidates", candidateRoutes);
app.use("/api/clients", clientRoutes);
app.use("/api/organization", organizationRoutes);
app.use("/api/team", teamRoutes);
app.use("/api/integrations", integrationRoutes);
app.use("/api/billing", billingRoutes);
app.use("/api/interviews", interviewRoutes);
app.use("/api/requirements", requirementRoutes);
app.use("/api/screening-forms", screeningFormRoutes);
app.use("/api", (_req, res) => res.status(501).json({ error: { code: "NOT_IMPLEMENTED", message: "This API module is not available yet." } }));
app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (typeof err === "object" && err !== null && "code" in err && err.code === 11000) { res.status(409).json({ error: { code: "DUPLICATE_RECORD", message: "A record with these details already exists." } }); return; }
  if (err instanceof mongoose.Error.ValidationError || err instanceof mongoose.Error.CastError) { res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Check the submitted record details." } }); return; }
  console.error("Unhandled API error", err);
  res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "An unexpected error occurred." } });
});

if (!env.success) {
  console.error("Set MONGODB_URI and a JWT_ACCESS_SECRET of at least 32 characters.");
  process.exitCode = 1;
} else {
  mongoose.connect(env.data.MONGODB_URI).then(() => app.listen(port, () => console.log(`RecruitBook API listening on ${port}`))).catch((error) => { console.error("Database connection failed", error); process.exitCode = 1; });
}
