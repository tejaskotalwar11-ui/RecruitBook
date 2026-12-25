import type { NextFunction, Request, Response } from "express";
import { createHmac, timingSafeEqual } from "node:crypto";
import { Membership, Organization, User } from "../models";

export type AuthContext = { userId: string; tenantId: string; role: string; name: string; email: string };
declare global { namespace Express { interface Request { auth?: AuthContext } } }
function signature(value: string, secret: string) { return createHmac("sha256", secret).update(value).digest("base64url"); }
export function signToken(payload: Record<string, string | number>, secret: string) {
  const head = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const input = `${head}.${body}`;
  return `${input}.${signature(input, secret)}`;
}
function decodeToken(token: string, secret: string): Record<string, unknown> | null {
  const parts = token.split("."); if (parts.length !== 3) return null;
  const expected = Buffer.from(signature(`${parts[0]}.${parts[1]}`, secret)); const actual = Buffer.from(parts[2]);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try { const body = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")); return Number(body.exp) > Math.floor(Date.now() / 1000) ? body : null; } catch { return null; }
}
export function issueSession(res: Response, claims: { sub: string; tenant: string }, secret: string) {
  const token = signToken({ ...claims, exp: Math.floor(Date.now() / 1000) + 60 * 60 * 8 }, secret);
  res.cookie("rb_session", token, { httpOnly: true, secure: process.env.COOKIE_SECURE === "true", sameSite: "lax", path: "/", maxAge: 8 * 60 * 60 * 1000 });
}
export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const secret = process.env.JWT_ACCESS_SECRET!;
  const raw = req.cookies?.rb_session as string | undefined;
  const token = raw ? decodeToken(raw, secret) : null;
  if (!token || typeof token.sub !== "string" || typeof token.tenant !== "string") { res.status(401).json({ error: { code: "UNAUTHENTICATED", message: "Sign in to access this workspace." } }); return; }
  try {
    const [membership, user, organization] = await Promise.all([
      Membership.findOne({ tenantId: token.tenant, userId: token.sub, active: true }).lean(),
      User.findById(token.sub).select("name email status").lean(),
      Organization.findById(token.tenant).select("status").lean(),
    ]);
    if (!membership || !user || user.status !== "active" || !organization || organization.status === "suspended") { res.clearCookie("rb_session", { path: "/" }); res.status(401).json({ error: { code: "SESSION_REVOKED", message: "Your workspace access is no longer active." } }); return; }
    req.auth = { userId: String(user._id), tenantId: String(membership.tenantId), role: membership.role, name: user.name, email: user.email };
    next();
  } catch (error) { next(error); }
}
export function requireCandidateAccess(req: Request, res: Response, next: NextFunction) {
  if (!req.auth) { res.status(401).json({ error: { code: "UNAUTHENTICATED", message: "Sign in to access this workspace." } }); return; }
  const role = req.auth.role;
  if (!["owner", "admin", "hr_manager", "team_lead", "recruiter"].includes(role)) { res.status(403).json({ error: { code: "FORBIDDEN", message: "You do not have permission to manage candidates." } }); return; }
  next();
}
