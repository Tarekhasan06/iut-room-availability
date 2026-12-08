// Admin sign-in with Google.
// GET    -> { clientId, email }   (email is null when not signed in)
// POST   { credential }           Google ID token from Sign in with Google; sets the admin cookie
// DELETE                          signs out

import { OAuth2Client } from "google-auth-library";
import { authConfigured, clearedCookie, isAdmin, sameOrigin, sessionCookie, sessionEmail } from "./_lib/auth.js";

const CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "";
const google = new OAuth2Client();

const fail = (res, status, code, message) => res.status(status).json({ code, message });

function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  try { return JSON.parse(req.body || "{}"); } catch { return {}; }
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const ready = !!CLIENT_ID && authConfigured();

  if (req.method === "GET") {
    return res.status(200).json({ clientId: ready ? CLIENT_ID : null, email: sessionEmail(req) });
  }
  if (!sameOrigin(req)) return fail(res, 403, "origin", "Request blocked.");

  if (req.method === "POST") {
    if (!ready) return fail(res, 503, "not_configured", "Admin sign-in is not set up yet.");
    const credential = String(readBody(req).credential || "");
    if (!credential) return fail(res, 400, "invalid", "Missing Google sign-in.");
    let payload;
    try {
      const ticket = await google.verifyIdToken({ idToken: credential, audience: CLIENT_ID });
      payload = ticket.getPayload();
    } catch {
      return fail(res, 401, "bad_token", "Google sign-in could not be verified. Try again.");
    }
    const email = String(payload.email || "").toLowerCase();
    if (!payload.email_verified || !isAdmin(email)) {
      return fail(res, 403, "not_admin", `${email || "This account"} is not allowed to book rooms.`);
    }
    res.setHeader("Set-Cookie", sessionCookie(email));
    return res.status(200).json({ email, name: payload.name || "" });
  }

  if (req.method === "DELETE") {
    res.setHeader("Set-Cookie", clearedCookie);
    return res.status(200).json({ ok: true });
  }

  res.setHeader("Allow", "GET, POST, DELETE");
  return fail(res, 405, "method", "Method not allowed.");
}
