const express = require('express');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const Event = require('../models/Event');
const Booking = require('../models/Booking');
const User = require('../models/User');
const EmailLog = require('../models/EmailLog');
const { Settings, getSettings, invalidateSettingsCache, DEFAULT_LOGIN_SLIDES } = require('../models/Settings');
const {
  DEFAULT_FROM_NAME,
  DEFAULT_FROM_EMAIL,
  DEFAULT_REMINDER_SUBJECT,
  DEFAULT_REMINDER_BODY,
  PLACEHOLDERS,
  formatBookingId,
  buildTemplateVars,
  renderTemplateText,
  toPlainText,
  renderBrandedEmailHtml,
} = require('../utils/reminderTemplate');
const { sendReminderBatch } = require('../utils/mailer');
const { auth, httpError, invalidateUserCache } = require('../middleware/auth');
const { SEAT_INDEX, seatsInRow, PUBLIC_LAYOUT } = require('../config/seatLayout');
const { seatCounts, currentOpenRow, withGlobalLocks } = require('../utils/seats');

const router = express.Router();
router.use(auth('admin'));

const POSTER_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const MAX_POSTER_CHARS = 2.5 * 1024 * 1024;
const MAX_SPEAKER_PHOTO_CHARS = 1.5 * 1024 * 1024;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const AUDIENCE_TYPES = new Set(['all', 'departments', 'semesters', 'faculty_students', 'custom']);

function readEventBody(b, { partial }) {
  const out = {};
  if (b.title !== undefined) {
    out.title = String(b.title).trim();
    if (!out.title) throw httpError(400, 'Event title is required.');
  } else if (!partial) throw httpError(400, 'Event title is required.');

  if (b.startsAt !== undefined) {
    const d = new Date(b.startsAt);
    if (Number.isNaN(d.getTime())) throw httpError(400, 'Please set a valid date and time.');
    out.startsAt = d;
  } else if (!partial) throw httpError(400, 'Please set the event date and time.');

  if (b.venue !== undefined) out.venue = String(b.venue).trim() || 'Hallama Auditorium';
  if (b.description !== undefined) out.description = String(b.description).trim();
  if (b.tagline !== undefined) out.tagline = String(b.tagline).trim().slice(0, 180);
  if (b.category !== undefined) out.category = String(b.category).trim().slice(0, 80);
  if (b.overview !== undefined) out.overview = String(b.overview).trim().slice(0, 4000);

  if (Array.isArray(b.highlights)) {
    out.highlights = b.highlights
      .map((h) => ({
        title: String(h?.title || '').trim().slice(0, 120),
        description: String(h?.description || '').trim().slice(0, 400),
      }))
      .filter((h) => h.title);
  }

  if (Array.isArray(b.speakers)) {
    out.speakers = b.speakers
      .map((s) => {
        const name = String(s?.name || '').trim().slice(0, 120);
        if (!name) return null;
        let photo = '';
        if (typeof s?.photo === 'string' && s.photo.trim()) {
          const p = s.photo.trim();
          if (!POSTER_RE.test(p)) throw httpError(400, `Speaker photo for ${name} must be a PNG, JPG or WEBP image.`);
          if (p.length > MAX_SPEAKER_PHOTO_CHARS) throw httpError(400, `Speaker photo for ${name} is too large.`);
          photo = p;
        }
        return {
          role: s?.role === 'guest' ? 'guest' : 'speaker',
          name,
          photo,
          designation: String(s?.designation || '').trim().slice(0, 120),
          organization: String(s?.organization || '').trim().slice(0, 160),
          bio: String(s?.bio || '').trim().slice(0, 800),
        };
      })
      .filter(Boolean);
  }

  if (Array.isArray(b.schedule)) {
    const items = [];
    for (const item of b.schedule) {
      const title = String(item?.title || '').trim().slice(0, 160);
      const startTime = String(item?.startTime || '').trim();
      const endTime = String(item?.endTime || '').trim();
      if (!title && !startTime && !endTime) continue;
      if (!title) throw httpError(400, 'Every schedule item must have a session title.');
      if (!TIME_RE.test(startTime) || !TIME_RE.test(endTime)) {
        throw httpError(400, `Please set valid start and end times for "${title}".`);
      }
      if (endTime <= startTime) {
        throw httpError(400, `End time must be after start time for "${title}".`);
      }
      items.push({
        title,
        startTime,
        endTime,
        speaker: String(item?.speaker || '').trim().slice(0, 120),
        description: String(item?.description || '').trim().slice(0, 500),
      });
    }
    items.sort((a, c) => a.startTime.localeCompare(c.startTime));
    out.schedule = items;
  }

  if (b.participation && typeof b.participation === 'object') {
    const p = b.participation;
    const audienceType = AUDIENCE_TYPES.has(p.audienceType) ? p.audienceType : 'all';
    const allDepartments = p.allDepartments !== undefined ? Boolean(p.allDepartments) : true;
    const allSemesters = p.allSemesters !== undefined ? Boolean(p.allSemesters) : true;
    out.participation = {
      audienceType,
      allDepartments,
      departments: allDepartments || !Array.isArray(p.departments)
        ? []
        : [...new Set(p.departments.map((d) => String(d).trim()).filter(Boolean))],
      allSemesters,
      semesters: allSemesters || !Array.isArray(p.semesters)
        ? []
        : [...new Set(p.semesters.map((s) => String(s).trim()).filter(Boolean))],
      customEligibility: String(p.customEligibility || '').trim().slice(0, 400),
    };
  }

  if (b.organizer && typeof b.organizer === 'object') {
    const o = b.organizer;
    out.organizer = {
      department: String(o.department || '').trim().slice(0, 140),
      facultyCoordinator: String(o.facultyCoordinator || '').trim().slice(0, 120),
      studentCoordinator: String(o.studentCoordinator || '').trim().slice(0, 120),
      contactPhone: String(o.contactPhone || '').trim().slice(0, 20),
      contactEmail: String(o.contactEmail || '').trim().slice(0, 140),
    };
  }

  for (const k of ['published', 'bookingOpen', 'sequentialRows']) {
    if (b[k] !== undefined) out[k] = Boolean(b[k]);
  }
  if (b.poster === null || b.poster === '') {
    out.poster = undefined;
    out.hasPoster = false;
  } else if (typeof b.poster === 'string') {
    if (!POSTER_RE.test(b.poster)) throw httpError(400, 'Poster must be a PNG, JPG or WEBP image.');
    if (b.poster.length > MAX_POSTER_CHARS) throw httpError(400, 'Poster image is too large.');
    out.poster = b.poster;
    out.hasPoster = true;
  }
  return out;
}

async function findEvent(id) {
  if (!mongoose.isValidObjectId(id)) throw httpError(404, 'Event not found.');
  const e = await Event.findById(id);
  if (!e) throw httpError(404, 'Event not found.');
  return e;
}

// ---------- Dashboard overview ----------
router.get('/overview', async (req, res) => {
  const since = new Date(Date.now() - 6 * 864e5);
  since.setHours(0, 0, 0, 0);
  const [students, staff, events, bookings, scanned, recent, signups] = await Promise.all([
    User.countDocuments({ role: 'student' }),
    User.countDocuments({ role: { $in: ['volunteer', 'admin'] } }),
    Event.countDocuments({}),
    Booking.countDocuments({}),
    Booking.countDocuments({ scannedAt: { $ne: null } }),
    Booking.find({}).sort({ createdAt: -1 }).limit(8)
      .populate('user', 'name dept sem').populate('event', 'title').lean(),
    User.aggregate([
      { $match: { role: 'student', createdAt: { $gte: since } } },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'Asia/Kolkata' } }, n: { $sum: 1 } } },
    ]),
  ]);
  const byDay = new Map(signups.map((s) => [s._id, s.n]));
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(Date.now() - i * 864e5);
    const key = d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    days.push({ day: key, n: byDay.get(key) || 0 });
  }
  res.json({
    totals: { students, staff, events, bookings, scanned },
    signups: days,
    recent: recent.map((b) => ({
      name: b.user?.name || '(deleted user)', dept: b.user?.dept, sem: b.user?.sem,
      seatId: b.seatId, eventTitle: b.event?.title || '', createdAt: b.createdAt, scannedAt: b.scannedAt,
    })),
  });
});

// ---------- Events ----------
router.post('/events', async (req, res) => {
  const data = readEventBody(req.body || {}, { partial: false });
  const guestRows = Array.isArray(req.body.guestRows) ? req.body.guestRows : ['A'];
  data.lockedSeats = guestRows.flatMap((r) => seatsInRow(String(r).toUpperCase()));
  data.createdBy = req.user._id;
  const event = await Event.create(data);
  res.status(201).json({ event: { id: event._id } });
});

router.put('/events/:id', async (req, res) => {
  const event = await findEvent(req.params.id);
  const data = readEventBody(req.body || {}, { partial: true });
  if ('poster' in data && data.poster === undefined) {
    event.poster = undefined;
    delete data.poster;
  }
  Object.assign(event, data);
  await event.save();
  res.json({ ok: true });
});

router.delete('/events/:id', async (req, res) => {
  const event = await findEvent(req.params.id);
  await Booking.deleteMany({ event: event._id });
  await event.deleteOne();
  res.json({ ok: true });
});

router.get('/events/:id/summary', async (req, res) => {
  const [event, { globalLockedSeats }] = await Promise.all([findEvent(req.params.id), getSettings()]);
  const bookings = await Booking.find({ event: event._id }).select('seatId scannedAt').lean();
  const ids = bookings.map((b) => b.seatId);
  const eff = withGlobalLocks(event, globalLockedSeats);
  res.json({
    counts: { ...seatCounts(eff, ids), scanned: bookings.filter((b) => b.scannedAt).length },
    openRow: event.sequentialRows ? currentOpenRow(eff, ids) : null,
  });
});

// Lock / unlock seats (guests, VIPs, broken seats, or open only N rows)
router.post('/events/:id/locks', async (req, res) => {
  const event = await findEvent(req.params.id);

  if (Array.isArray(req.body?.openRows)) {
    const openSet = new Set(req.body.openRows.map((r) => String(r).toUpperCase()));
    const allRowLabels = PUBLIC_LAYOUT.rows.map((r) => r.label);
    const validOpen = allRowLabels.filter((r) => openSet.has(r));
    if (!validOpen.length) throw httpError(400, 'Select at least one valid row to free.');

    const toLockAll = allRowLabels.filter((r) => !openSet.has(r)).flatMap((r) => seatsInRow(r));
    const booked = new Set(await Booking.distinct('seatId', { event: event._id }));
    const skipped = toLockAll.filter((s) => booked.has(s));
    const nextLocked = toLockAll.filter((s) => !booked.has(s));

    await Event.updateOne({ _id: event._id }, { $set: { lockedSeats: nextLocked } });
    return res.json({ ok: true, freedRows: validOpen, lockedCount: nextLocked.length, skipped });
  }

  const lock = Boolean(req.body?.lock);
  let seatIds = [];
  if (req.body?.row) seatIds = seatsInRow(String(req.body.row).toUpperCase());
  else if (Array.isArray(req.body?.seatIds)) seatIds = req.body.seatIds.map((s) => String(s).toUpperCase()).filter((s) => SEAT_INDEX.has(s));
  if (!seatIds.length) throw httpError(400, 'No valid seats selected.');

  let skipped = [];
  if (lock) {
    const booked = new Set(await Booking.distinct('seatId', { event: event._id, seatId: { $in: seatIds } }));
    skipped = seatIds.filter((s) => booked.has(s));
    seatIds = seatIds.filter((s) => !booked.has(s));
    await Event.updateOne({ _id: event._id }, { $addToSet: { lockedSeats: { $each: seatIds } } });
  } else {
    await Event.updateOne({ _id: event._id }, { $pullAll: { lockedSeats: seatIds } });
  }
  res.json({ ok: true, changed: seatIds.length, skipped });
});

// Toggle row limit ON/OFF and set how many student rows (after guest Row A) are open to book
router.post('/events/:id/row-limit', async (req, res) => {
  const event = await findEvent(req.params.id);
  const enabled = Boolean(req.body?.enabled);
  const studentRows = PUBLIC_LAYOUT.rows.map((r) => r.label).filter((r) => r !== 'A');
  const count = Math.max(1, Math.min(studentRows.length, Number(req.body?.count) || event.openRowCount || 5));

  const booked = new Set(await Booking.distinct('seatId', { event: event._id }));
  const guestSeats = seatsInRow('A');
  let nextLocked = [];

  if (enabled) {
    const lockedRows = studentRows.slice(count); // everything after the first N student rows
    nextLocked = [...guestSeats, ...lockedRows.flatMap((r) => seatsInRow(r))].filter((s) => !booked.has(s));
    event.sequentialRows = false; // allow students to pick any seat across all N opened rows
  } else {
    // Turn off row limit: keep guest Row A reserved, open all student rows B..T
    nextLocked = guestSeats.filter((s) => !booked.has(s));
  }

  event.rowLimitEnabled = enabled;
  event.openRowCount = count;
  event.lockedSeats = nextLocked;
  await event.save();

  const openRows = enabled ? studentRows.slice(0, count) : studentRows;
  res.json({ ok: true, enabled, count, openRows });
});

// All bookings of an event
router.get('/events/:id/bookings', async (req, res) => {
  const event = await findEvent(req.params.id);
  const list = await Booking.find({ event: event._id })
    .populate('user', 'name email phone dept sem college')
    .populate('scannedBy', 'name')
    .sort({ createdAt: 1 })
    .lean();
  res.json({
    bookings: list.map((b) => ({
      id: b._id,
      seatId: b.seatId,
      row: b.row,
      createdAt: b.createdAt,
      scannedAt: b.scannedAt,
      scannedBy: b.scannedBy?.name || null,
      user: b.user || { name: '(deleted user)' },
    })),
  });
});

// Cancel a booking (frees the seat)
router.delete('/bookings/:id', async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw httpError(404, 'Booking not found.');
  const r = await Booking.deleteOne({ _id: req.params.id });
  if (!r.deletedCount) throw httpError(404, 'Booking not found.');
  res.json({ ok: true });
});

// ---------- Students ----------
router.get('/students', async (req, res) => {
  const students = await User.find({ role: 'student' }).sort({ createdAt: -1 }).lean();
  let bookingByUser = new Map();
  if (req.query.eventId && mongoose.isValidObjectId(req.query.eventId)) {
    const bookings = await Booking.find({ event: req.query.eventId }).select('user seatId scannedAt').lean();
    bookingByUser = new Map(bookings.map((b) => [String(b.user), b]));
  }
  res.json({
    students: students.map((u) => {
      const b = bookingByUser.get(String(u._id));
      return {
        id: u._id, name: u.name, email: u.email, phone: u.phone, dept: u.dept, sem: u.sem, section: u.section || '', college: u.college,
        createdAt: u.createdAt, lastLoginAt: u.lastLoginAt,
        booking: b ? { id: b._id, seatId: b.seatId, scannedAt: b.scannedAt } : null,
      };
    }),
  });
});

router.delete('/students/:id', async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw httpError(404, 'Student not found.');
  const r = await User.deleteOne({ _id: req.params.id, role: 'student' });
  if (!r.deletedCount) throw httpError(404, 'Student not found.');
  invalidateUserCache(req.params.id);
  await Booking.deleteMany({ user: req.params.id });
  res.json({ ok: true });
});

// ---------- Staff (volunteers & admins) ----------
router.get('/staff', async (req, res) => {
  const staff = await User.find({ role: { $in: ['volunteer', 'admin'] } }).sort({ role: 1, name: 1 });
  res.json({ staff: staff.map((u) => u.toPublic()) });
});

router.post('/staff', async (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  const email = String(b.email || '').trim().toLowerCase();
  const phone = String(b.phone || '').replace(/\D/g, '').slice(-10);
  const password = String(b.password || '');
  const role = b.role === 'admin' ? 'admin' : 'volunteer';
  if (name.length < 2) throw httpError(400, 'Name is required.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw httpError(400, 'A valid email is required.');
  if (phone && phone.length !== 10) throw httpError(400, 'Phone must be 10 digits.');
  if (password.length < 6) throw httpError(400, 'Password must be at least 6 characters.');
  try {
    const user = await User.create({
      name, email, phone: phone || undefined, role,
      passwordHash: await bcrypt.hash(password, 10),
    });
    res.status(201).json({ user: user.toPublic() });
  } catch (e) {
    if (e.code === 11000) throw httpError(409, 'This email or phone is already used by another account.');
    throw e;
  }
});

router.delete('/staff/:id', async (req, res) => {
  if (String(req.params.id) === String(req.user._id)) throw httpError(400, 'You cannot remove your own account.');
  if (!mongoose.isValidObjectId(req.params.id)) throw httpError(404, 'Account not found.');
  const r = await User.deleteOne({ _id: req.params.id, role: { $in: ['volunteer', 'admin'] } });
  if (!r.deletedCount) throw httpError(404, 'Account not found.');
  invalidateUserCache(req.params.id);
  res.json({ ok: true });
});

// ---------- Global Settings (Manage Seats + UI Customizations) ----------
const SLIDE_PATH_RE = /^\/img\/[A-Za-z0-9_.-]+$/;

router.get('/settings', async (req, res) => {
  const [s, emailLogs] = await Promise.all([
    getSettings(),
    EmailLog.find({}).sort({ createdAt: -1 }).limit(15).lean(),
  ]);
  res.json({
    layout: PUBLIC_LAYOUT,
    globalLockedSeats: s.globalLockedSeats,
    loginSlides: s.loginSlides,
    defaultSlides: DEFAULT_LOGIN_SLIDES,
    hasCustomSlides: s.hasCustomSlides,
    reminderEmail: s.reminderEmail,
    reminderDefaults: {
      fromName: DEFAULT_FROM_NAME,
      fromEmail: DEFAULT_FROM_EMAIL,
      subject: DEFAULT_REMINDER_SUBJECT,
      bodyTemplate: DEFAULT_REMINDER_BODY,
      placeholders: PLACEHOLDERS,
    },
    emailLogs: emailLogs.map((l) => ({
      id: l._id,
      eventTitle: l.eventTitle,
      mode: l.mode,
      subject: l.subject,
      recipientCount: l.recipientCount,
      sentCount: l.sentCount,
      failedCount: l.failedCount,
      errors: l.failures || [],
      createdAt: l.createdAt,
    })),
  });
});

router.post('/settings/seats', async (req, res) => {
  const b = req.body || {};
  await getSettings();

  if (b.clearAll) {
    const updated = await Settings.findOneAndUpdate(
      { key: 'global' },
      { $set: { globalLockedSeats: [] } },
      { new: true }
    ).lean();
    invalidateSettingsCache(updated);
    return res.json({ ok: true, globalLockedSeats: updated.globalLockedSeats });
  }

  const lock = Boolean(b.lock);
  let seatIds = [];
  if (b.row) seatIds = seatsInRow(String(b.row).toUpperCase());
  else if (Array.isArray(b.seatIds)) {
    seatIds = b.seatIds.map((s) => String(s).toUpperCase()).filter((s) => SEAT_INDEX.has(s));
  }
  if (!seatIds.length) throw httpError(400, 'No valid seats selected.');

  const op = lock
    ? { $addToSet: { globalLockedSeats: { $each: seatIds } } }
    : { $pullAll: { globalLockedSeats: seatIds } };
  const updated = await Settings.findOneAndUpdate({ key: 'global' }, op, { new: true }).lean();
  invalidateSettingsCache(updated);
  res.json({ ok: true, changed: seatIds.length, globalLockedSeats: updated.globalLockedSeats });
});

router.put('/settings/slides', async (req, res) => {
  const b = req.body || {};
  await getSettings();

  if (b.reset) {
    const updated = await Settings.findOneAndUpdate(
      { key: 'global' },
      { $set: { loginSlides: [] } },
      { new: true }
    ).lean();
    invalidateSettingsCache(updated);
    return res.json({ ok: true, loginSlides: DEFAULT_LOGIN_SLIDES, hasCustomSlides: false });
  }

  if (!Array.isArray(b.slides) || !b.slides.length) {
    throw httpError(400, 'At least one slide image is required.');
  }
  if (b.slides.length > 10) {
    throw httpError(400, 'You can add up to 10 slides.');
  }

  const cleaned = b.slides.map((item, idx) => {
    const img = String(item?.image || '').trim();
    if (!img) throw httpError(400, `Slide #${idx + 1} is missing an image.`);
    if (!POSTER_RE.test(img) && !SLIDE_PATH_RE.test(img)) {
      throw httpError(400, `Slide #${idx + 1} must be a PNG, JPG, or WEBP image.`);
    }
    if (POSTER_RE.test(img) && img.length > MAX_POSTER_CHARS) {
      throw httpError(400, `Slide #${idx + 1} image is too large.`);
    }
    const pos = ['center', 'top', 'bottom', 'left', 'right'].includes(item?.position) ? item.position : 'center';
    const hover = ['zoom', 'brighten', 'none'].includes(item?.hoverEffect) ? item.hoverEffect : 'zoom';
    return {
      image: img,
      category: String(item?.category || '').trim().slice(0, 80) || 'University Events',
      title: String(item?.title || '').trim().slice(0, 160) || 'GM University',
      date: String(item?.date || '').trim().slice(0, 120),
      description: String(item?.description || '').trim().slice(0, 400),
      position: pos,
      hoverEffect: hover,
      pinned: Boolean(item?.pinned),
    };
  });

  const updated = await Settings.findOneAndUpdate(
    { key: 'global' },
    { $set: { loginSlides: cleaned } },
    { new: true }
  ).lean();
  invalidateSettingsCache(updated);
  res.json({ ok: true, loginSlides: updated.loginSlides, hasCustomSlides: true });
});

// ---------- Admin Reminder Email System ----------
const EMAIL_CHECK_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function parseManualEmails(raw) {
  const items = Array.isArray(raw) ? raw : String(raw || '').split(/[\s,;]+/);
  return [...new Set(items.map((e) => String(e || '').trim().toLowerCase()).filter((e) => EMAIL_CHECK_RE.test(e)))];
}

router.put('/settings/email', async (req, res) => {
  const b = req.body || {};
  await getSettings();

  if (b.resetTemplate) {
    const updated = await Settings.findOneAndUpdate(
      { key: 'global' },
      {
        $set: {
          'reminderEmail.fromName': DEFAULT_FROM_NAME,
          'reminderEmail.fromEmail': DEFAULT_FROM_EMAIL,
          'reminderEmail.subject': DEFAULT_REMINDER_SUBJECT,
          'reminderEmail.bodyTemplate': DEFAULT_REMINDER_BODY,
        },
      },
      { new: true }
    ).lean();
    invalidateSettingsCache(updated);
    const s = await getSettings();
    return res.json({ ok: true, reminderEmail: s.reminderEmail });
  }

  const update = {};
  if (b.fromName !== undefined) update['reminderEmail.fromName'] = String(b.fromName || '').trim().slice(0, 80) || DEFAULT_FROM_NAME;
  if (b.fromEmail !== undefined) {
    const em = String(b.fromEmail || '').trim().toLowerCase() || DEFAULT_FROM_EMAIL;
    if (!EMAIL_CHECK_RE.test(em)) throw httpError(400, 'Sender email must be a valid email address.');
    update['reminderEmail.fromEmail'] = em;
  }
  if (b.subject !== undefined) {
    const subj = String(b.subject || '').trim().slice(0, 200);
    if (!subj) throw httpError(400, 'Email subject cannot be empty.');
    update['reminderEmail.subject'] = subj;
  }
  if (b.bodyTemplate !== undefined) {
    const body = String(b.bodyTemplate || '').trim().slice(0, 8000);
    if (!body) throw httpError(400, 'Email body cannot be empty.');
    update['reminderEmail.bodyTemplate'] = body;
  }
  if (b.clearAppPassword) {
    update['reminderEmail.gmailAppPassword'] = '';
  } else if (typeof b.gmailAppPassword === 'string' && b.gmailAppPassword.trim()) {
    update['reminderEmail.gmailAppPassword'] = b.gmailAppPassword.replace(/\s+/g, '').slice(0, 200);
  }
  if (b.clearWebhook) {
    update['reminderEmail.webhookUrl'] = '';
    update['reminderEmail.webhookSecret'] = '';
  } else {
    if (typeof b.webhookUrl === 'string' && b.webhookUrl.trim()) {
      const u = b.webhookUrl.trim().slice(0, 600);
      if (!/^https?:\/\/.+/i.test(u)) throw httpError(400, 'Webhook URL must start with http:// or https://');
      update['reminderEmail.webhookUrl'] = u;
    }
    if (typeof b.webhookSecret === 'string' && b.webhookSecret.trim()) {
      update['reminderEmail.webhookSecret'] = b.webhookSecret.trim().slice(0, 200);
    }
  }

  const updated = await Settings.findOneAndUpdate(
    { key: 'global' },
    { $set: update },
    { new: true }
  ).lean();
  invalidateSettingsCache(updated);
  const s = await getSettings();
  res.json({ ok: true, reminderEmail: s.reminderEmail });
});

router.get('/events/:id/reminder-recipients', async (req, res) => {
  const event = await findEvent(req.params.id);
  const list = await Booking.find({ event: event._id })
    .populate('user', 'name email phone dept sem college')
    .sort({ seatId: 1, createdAt: 1 })
    .lean();

  res.json({
    event: {
      id: event._id,
      title: event.title,
      venue: event.venue,
      startsAt: event.startsAt,
      autoReminder: {
        enabled: Boolean(event.autoReminder?.enabled),
        hoursBefore: Number(event.autoReminder?.hoursBefore || 24),
        lastRunAt: event.autoReminder?.lastRunAt || null,
        sentCount: Number(event.autoReminder?.sentCount || 0),
      },
    },
    participants: list.map((b) => ({
      bookingId: b._id,
      userId: b.user?._id || null,
      name: b.user?.name || '(deleted user)',
      email: b.user?.email || '',
      phone: b.user?.phone || '',
      dept: b.user?.dept || '',
      sem: b.user?.sem || '',
      seatId: b.seatId,
      row: b.row,
      bookingCode: formatBookingId(b),
      scannedAt: b.scannedAt || null,
      reminderSentAt: b.reminderSentAt || null,
    })),
  });
});

router.put('/events/:id/auto-reminder', async (req, res) => {
  const event = await findEvent(req.params.id);
  const enabled = Boolean(req.body?.enabled);
  const hours = Number(req.body?.hoursBefore ?? event.autoReminder?.hoursBefore ?? 24);
  if (Number.isNaN(hours) || hours < 0.25 || hours > 720) {
    throw httpError(400, 'Hours before event must be between 0.25 and 720.');
  }
  event.autoReminder = {
    enabled,
    hoursBefore: Math.round(hours * 100) / 100,
    lastRunAt: event.autoReminder?.lastRunAt || null,
    sentCount: Number(event.autoReminder?.sentCount || 0),
  };
  await event.save();
  res.json({ ok: true, autoReminder: event.autoReminder });
});

router.post('/email/preview', async (req, res) => {
  const b = req.body || {};
  const event = await findEvent(b.eventId);
  const s = await getSettings();
  let sampleBooking = null;
  if (b.bookingId && mongoose.isValidObjectId(b.bookingId)) {
    sampleBooking = await Booking.findOne({ _id: b.bookingId, event: event._id }).populate('user', 'name email').lean();
  }
  if (!sampleBooking) {
    sampleBooking = await Booking.findOne({ event: event._id }).populate('user', 'name email').lean();
  }
  if (!sampleBooking) {
    sampleBooking = { seatId: 'B12', ticketCode: 'A1B2C3D4E5F6A1B2C3D4E5F6', user: { name: 'Shrikant' } };
  }

  const vars = buildTemplateVars({ event, booking: sampleBooking, fallbackEmail: 'student@gmu.ac.in' });
  const subjTpl = String(b.subject || s.reminderEmail.subject || DEFAULT_REMINDER_SUBJECT).trim();
  const bodyTpl = String(b.bodyTemplate || s.reminderEmail.bodyTemplate || DEFAULT_REMINDER_BODY).trim();
  const subject = toPlainText(renderTemplateText(subjTpl, vars));
  const renderedBody = renderTemplateText(bodyTpl, vars);
  const html = renderBrandedEmailHtml({
    subject,
    renderedBody,
    logoSrc: '/img/logo.png',
    fromEmail: s.reminderEmail.fromEmail,
  });
  res.json({ subject, text: toPlainText(renderedBody), html });
});

router.post('/email/send', async (req, res) => {
  const b = req.body || {};
  const event = await findEvent(b.eventId);
  const bookings = await Booking.find({ event: event._id })
    .populate('user', 'name email')
    .lean();

  const subjectTemplate = String(b.subject || '').trim() || undefined;
  const bodyTemplate = String(b.bodyTemplate || '').trim() || undefined;

  if (b.testEmail) {
    const testEmail = String(b.testEmail).trim().toLowerCase();
    if (!EMAIL_CHECK_RE.test(testEmail)) throw httpError(400, 'Please enter a valid test email address.');
    const sampleBooking = bookings[0] || { seatId: 'B12', ticketCode: 'A1B2C3D4E5F6A1B2C3D4E5F6' };
    const result = await sendReminderBatch({
      event,
      targets: [{ email: testEmail, name: req.user.name || 'Admin Test', booking: sampleBooking }],
      subjectTemplate,
      bodyTemplate,
      sentBy: req.user._id,
      mode: 'test',
    });
    if (result.failedCount && !result.sentCount) {
      throw httpError(502, result.errors[0] || 'Failed to send test email.');
    }
    return res.json({ ok: true, isTest: true, ...result });
  }

  const targetMode = ['all', 'unreminded', 'selected', 'manual'].includes(b.targetMode) ? b.targetMode : 'all';
  const targets = [];

  if (targetMode === 'all' || targetMode === 'unreminded') {
    for (const bk of bookings) {
      if (!bk.user?.email || !EMAIL_CHECK_RE.test(bk.user.email)) continue;
      if (targetMode === 'unreminded' && bk.reminderSentAt) continue;
      targets.push({ email: bk.user.email, name: bk.user.name, booking: bk });
    }
  } else if (targetMode === 'selected') {
    const wanted = new Set(Array.isArray(b.bookingIds) ? b.bookingIds.map(String) : []);
    for (const bk of bookings) {
      if (!wanted.has(String(bk._id))) continue;
      if (!bk.user?.email || !EMAIL_CHECK_RE.test(bk.user.email)) continue;
      targets.push({ email: bk.user.email, name: bk.user.name, booking: bk });
    }
  }

  const manualEmails = parseManualEmails(b.manualEmails);
  if (manualEmails.length) {
    const bookingByEmail = new Map();
    for (const bk of bookings) {
      const em = String(bk.user?.email || '').trim().toLowerCase();
      if (em) bookingByEmail.set(em, bk);
    }
    for (const email of manualEmails) {
      const matched = bookingByEmail.get(email) || null;
      targets.push({
        email,
        name: matched?.user?.name || email.split('@')[0],
        booking: matched,
      });
    }
  }

  if (!targets.length) {
    throw httpError(400, 'Select at least one participant or enter a valid recipient email.');
  }

  const result = await sendReminderBatch({
    event,
    targets,
    subjectTemplate,
    bodyTemplate,
    sentBy: req.user._id,
    mode: 'manual',
  });

  if (result.failedCount && !result.sentCount) {
    throw httpError(502, result.errors[0] || 'Failed to deliver reminder emails.');
  }

  res.json({ ok: true, ...result });
});

module.exports = router;
