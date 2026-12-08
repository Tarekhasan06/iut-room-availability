// Bookings API for quiz and extra-class room bookings.
// Storage: MongoDB (the luxe-db Atlas cluster), database "iut_rooms", collection "bookings".
// Each booking's _id is "<date>_<slot>_<room>", so the unique _id index makes
// "one booking per room per period" atomic: two people can never book the same slot.

import { randomBytes } from "node:crypto";
import { MongoClient } from "mongodb";

const ROOMS = new Set(["101","102","409","411","604","606","ANX","CSE L4","DL","MS","AML","FTL","EEE Lab","ICT L1","ICT L2","CzL","AL"]);
const PURPOSES = new Set(["Quiz", "Extra class"]);
const SEMESTERS = new Set(["ME1A","ME1B","IPE1","ME3A","ME3B","IPE3","ME5A","ME5B","IPE5","ME7A","ME7B","IPE7","PG"]);
const COURSE_RE = /^[A-Za-z][A-Za-z0-9 .\/&-]{1,29}$/; // e.g. "CSE 4373", "ME 4305/4195"
const KEEP_DAYS = 180; // a booking is deleted automatically ~6 months after its date
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const URI = process.env.MONGODB_URI;

// Reuse one client across invocations of a warm function.
let colPromise = null;
function bookingsCollection() {
  if (!colPromise) {
    colPromise = (async () => {
      const client = new MongoClient(URI, { maxPoolSize: 5, serverSelectionTimeoutMS: 8000 });
      await client.connect();
      const col = client.db("iut_rooms").collection("bookings");
      await Promise.all([
        col.createIndex({ date: 1 }),
        col.createIndex({ expireAt: 1 }, { expireAfterSeconds: 0 }),
      ]);
      return col;
    })().catch((e) => { colPromise = null; throw e; });
  }
  return colPromise;
}

const fail = (res, status, code, message) => res.status(status).json({ code, message });
const validDate = (d) => typeof d === "string" && DATE_RE.test(d) && !Number.isNaN(Date.parse(d));
const idOf = (date, slot, room) => `${date}_${slot}_${room.replace(/\s+/g, "-")}`;
const PUBLIC = { projection: { token: 0, expireAt: 0 } };

function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  try { return JSON.parse(req.body || "{}"); } catch { return {}; }
}

async function list(req, res) {
  const dates = String(req.query.dates || "").split(",").filter(Boolean);
  if (!dates.length || dates.length > 7 || !dates.every(validDate)) {
    return fail(res, 400, "invalid", "Pass up to 7 dates as ?dates=YYYY-MM-DD,...");
  }
  const col = await bookingsCollection();
  const bookings = await col.find({ date: { $in: dates } }, PUBLIC).toArray();
  res.setHeader("Cache-Control", "no-store");
  return res.status(200).json({ bookings });
}

async function create(req, res) {
  const b = readBody(req);
  const date = b.date, slot = Number(b.slot), room = b.room, purpose = b.purpose;
  const title = String(b.title || "").trim(), by = String(b.by || "").trim();
  const sem = b.sem, course = String(b.course || "").trim().replace(/\s+/g, " ");
  if (!validDate(date) || !Number.isInteger(slot) || slot < 1 || slot > 7 || !ROOMS.has(room) || !PURPOSES.has(purpose)) {
    return fail(res, 400, "invalid", "Check the date, period, room and purpose.");
  }
  if (!SEMESTERS.has(sem)) return fail(res, 400, "invalid", "Pick the semester.");
  if (!COURSE_RE.test(course)) return fail(res, 400, "invalid", "Enter a course code like CSE 4373.");
  if (title.length > 80 || !by || by.length > 60) {
    return fail(res, 400, "invalid", "Name is required (up to 60 characters); details can be up to 80.");
  }
  const token = randomBytes(18).toString("base64url");
  const expireAt = new Date(Date.parse(date) + KEEP_DAYS * 86400000);
  const booking = { _id: idOf(date, slot, room), date, slot, room, purpose, sem, course, title, by, at: Date.now() };
  const col = await bookingsCollection();
  try {
    await col.insertOne({ ...booking, token, expireAt });
  } catch (e) {
    if (e && e.code === 11000) return fail(res, 409, "taken", "Someone just booked this room for that period.");
    throw e;
  }
  return res.status(201).json({ booking, token });
}

async function remove(req, res) {
  const b = readBody(req);
  const date = b.date, slot = Number(b.slot), room = b.room, token = String(b.token || "");
  if (!validDate(date) || !ROOMS.has(room) || !Number.isInteger(slot) || !token) {
    return fail(res, 400, "invalid", "Missing booking details.");
  }
  const col = await bookingsCollection();
  const _id = idOf(date, slot, room);
  const { deletedCount } = await col.deleteOne({ _id, token });
  if (deletedCount === 1) return res.status(200).json({ ok: true });
  const stillThere = await col.countDocuments({ _id }, { limit: 1 });
  if (!stillThere) return res.status(200).json({ ok: true }); // already gone
  return fail(res, 403, "forbidden", "Only the device that made this booking can remove it.");
}

export default async function handler(req, res) {
  if (!URI) return fail(res, 503, "not_configured", "Bookings storage is not set up.");
  try {
    if (req.method === "GET") return await list(req, res);
    if (req.method === "POST") return await create(req, res);
    if (req.method === "DELETE") return await remove(req, res);
    res.setHeader("Allow", "GET, POST, DELETE");
    return fail(res, 405, "method", "Method not allowed.");
  } catch (e) {
    console.error(e);
    return fail(res, 502, "unavailable", "Bookings are unavailable right now.");
  }
}
