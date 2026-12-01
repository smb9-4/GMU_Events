const mongoose = require('mongoose');
const {
  DEFAULT_FROM_NAME,
  DEFAULT_FROM_EMAIL,
  DEFAULT_REMINDER_SUBJECT,
  DEFAULT_REMINDER_BODY,
} = require('../utils/reminderTemplate');

const DEFAULT_LOGIN_SLIDES = [
  {
    image: '/img/event-tedx-1.png',
    category: 'TEDx & Conferences',
    title: 'Ideas worth\nsharing.',
    date: 'GM University Auditorium',
    description: 'Experience inspiring talks, bold ideas and unforgettable moments on campus.',
  },
  {
    image: '/img/event-tedx-2.png',
    category: 'TEDx & Conferences',
    title: 'The stage\nis yours.',
    date: 'University Conference Season',
    description: 'A premier platform for speakers, learners and future leaders to exchange perspectives.',
  },
  {
    image: '/img/event-tedx-3.png',
    category: 'Cultural Festivals',
    title: 'Celebrate\ntogether.',
    date: 'Campus Cultural Showcase',
    description: 'Discover music, dance and performances that bring the university community together.',
  },
  {
    image: '/img/event-festival.png',
    category: 'University Events',
    title: 'Beyond the\nclassroom.',
    date: 'Campus Activities',
    description: 'From cultural festivals to student achievements, explore everything happening at GM University.',
  },
];

const slideSchema = new mongoose.Schema(
  {
    image: { type: String, required: true },
    category: { type: String, trim: true, maxlength: 80, default: 'University Events' },
    title: { type: String, trim: true, maxlength: 160, default: 'GM University' },
    date: { type: String, trim: true, maxlength: 120, default: 'Campus Activities' },
    description: { type: String, trim: true, maxlength: 400, default: '' },
    position: { type: String, enum: ['center', 'top', 'bottom', 'left', 'right'], default: 'center' },
    hoverEffect: { type: String, enum: ['zoom', 'brighten', 'none'], default: 'zoom' },
    pinned: { type: Boolean, default: false },
  },
  { _id: false }
);

const reminderEmailSchema = new mongoose.Schema(
  {
    fromName: { type: String, trim: true, maxlength: 80, default: DEFAULT_FROM_NAME },
    fromEmail: { type: String, trim: true, lowercase: true, maxlength: 140, default: DEFAULT_FROM_EMAIL },
    subject: { type: String, trim: true, maxlength: 200, default: DEFAULT_REMINDER_SUBJECT },
    bodyTemplate: { type: String, trim: true, maxlength: 8000, default: DEFAULT_REMINDER_BODY },
    gmailAppPassword: { type: String, trim: true, maxlength: 200, default: '' },
    webhookUrl: { type: String, trim: true, maxlength: 600, default: '' },
    webhookSecret: { type: String, trim: true, maxlength: 200, default: '' },
  },
  { _id: false }
);

const settingsSchema = new mongoose.Schema(
  {
    key: { type: String, unique: true, default: 'global' },
    globalLockedSeats: { type: [String], default: [] },
    loginSlides: { type: [slideSchema], default: [] },
    reminderEmail: { type: reminderEmailSchema, default: () => ({}) },
  },
  { timestamps: true }
);

const Settings = mongoose.model('Settings', settingsSchema);

let settingsCache = null;

function formatReminderEmail(doc) {
  const re = doc?.reminderEmail || {};
  const hasEnvPass = Boolean((process.env.GMAIL_APP_PASSWORD || process.env.SMTP_PASS || '').trim());
  const hasEnvWebhook = Boolean((process.env.MAIL_WEBHOOK_URL || '').trim());
  const hasDbPass = Boolean((re.gmailAppPassword || '').trim());
  const hasDbWebhook = Boolean((re.webhookUrl || '').trim());
  const transportMode = (hasEnvWebhook || hasDbWebhook)
    ? 'webhook'
    : (hasEnvPass || hasDbPass)
      ? 'gmail'
      : 'none';

  return {
    fromName: re.fromName || DEFAULT_FROM_NAME,
    fromEmail: (process.env.GMAIL_USER || re.fromEmail || DEFAULT_FROM_EMAIL).trim().toLowerCase(),
    subject: re.subject || DEFAULT_REMINDER_SUBJECT,
    bodyTemplate: re.bodyTemplate || DEFAULT_REMINDER_BODY,
    hasAppPassword: hasEnvPass || hasDbPass,
    hasDbAppPassword: hasDbPass,
    hasWebhook: hasEnvWebhook || hasDbWebhook,
    webhookUrl: hasDbWebhook ? re.webhookUrl : '',
    envConfigured: hasEnvPass || hasEnvWebhook,
    transportMode,
  };
}

function formatSettings(doc) {
  return {
    globalLockedSeats: Array.isArray(doc?.globalLockedSeats) ? doc.globalLockedSeats : [],
    loginSlides: Array.isArray(doc?.loginSlides) && doc.loginSlides.length ? doc.loginSlides : DEFAULT_LOGIN_SLIDES,
    hasCustomSlides: Array.isArray(doc?.loginSlides) && doc.loginSlides.length > 0,
    reminderEmail: formatReminderEmail(doc),
  };
}

async function getRawMailConfig() {
  const doc = await Settings.findOne({ key: 'global' }).lean();
  const re = doc?.reminderEmail || {};
  return {
    fromName: re.fromName || DEFAULT_FROM_NAME,
    fromEmail: (process.env.GMAIL_USER || re.fromEmail || DEFAULT_FROM_EMAIL).trim().toLowerCase(),
    subject: re.subject || DEFAULT_REMINDER_SUBJECT,
    bodyTemplate: re.bodyTemplate || DEFAULT_REMINDER_BODY,
    gmailAppPassword: (process.env.GMAIL_APP_PASSWORD || process.env.SMTP_PASS || re.gmailAppPassword || '').replace(/\s+/g, ''),
    smtpHost: (process.env.SMTP_HOST || '').trim(),
    smtpPort: Number(process.env.SMTP_PORT || 0) || 465,
    webhookUrl: (process.env.MAIL_WEBHOOK_URL || re.webhookUrl || '').trim(),
    webhookSecret: (process.env.MAIL_WEBHOOK_SECRET || re.webhookSecret || '').trim(),
  };
}

async function getSettings() {
  if (settingsCache) return settingsCache;
  let doc = await Settings.findOne({ key: 'global' }).lean();
  if (!doc) {
    doc = (await Settings.create({ key: 'global', globalLockedSeats: [], loginSlides: [] })).toObject();
  }
  settingsCache = formatSettings(doc);
  return settingsCache;
}

function invalidateSettingsCache(doc) {
  settingsCache = doc ? formatSettings(doc) : null;
}

module.exports = { Settings, getSettings, getRawMailConfig, invalidateSettingsCache, DEFAULT_LOGIN_SLIDES };
