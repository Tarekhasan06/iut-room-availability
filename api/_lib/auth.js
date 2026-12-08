// Admin sessions: a signed, HttpOnly cookie issued after a verified Google sign-in.
// Only emails listed in the ADMIN_EMAILS env var (comma-separated) can hold a session.
// Removing an email from ADMIN_EMAILS revokes its session on the next request.

import { createHmac, timingSafeEqual } from "node:crypto";

const COOKIE = "iut_admin";
const MAX_AGE = 7 * 24 * 60 * 60; // 7 days
const SECRET = process.env.SESSION_SECRET || "";

export const adminEmails = () =>
  new Set((process.env.ADMIN_EMAILS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));

export const isAdmin = (email) => !!email && adminEmails().has(String(email).toLowerCase());

const sign = (payload) => createHmac("sha256", SECRET).update(payload).digest("base64url");

export function sessionCookie(email) {
  const payload = Buffer.from(JSON.stringify({ email, exp: Date.now() + MAX_AGE * 1000 })).toString("base64url");
  return `${COOKIE}=${payload}.${sign(payload)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${MAX_AGE}`;
}

export const clearedCookie = `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;

// Returns the signed-in admin's email, or null.
export function sessionEmail(req) {
  if (SECRET.length < 32) return null;
  const raw = (req.headers.cookie || "").split(/;\s*/).find((c) => c.startsWith(COOKIE + "="));
  if (!raw) return null;
  const [payload, sig] = raw.slice(COOKIE.length + 1).split(".");
  if (!payload || !sig) return null;
  const expected = Buffer.from(sign(payload)), given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const { email, exp } = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (!exp || Date.now() > exp || !isAdmin(email)) return null;
    return email;
  } catch {
    return null;
  }
}

// Blocks cross-site form/fetch posts that would ride on the admin cookie.
export function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // non-browser clients carry no admin cookie by default
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

export const authConfigured = () => SECRET.length >= 32 && adminEmails().size > 0;
