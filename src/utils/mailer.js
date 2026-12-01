const fs = require('fs');
const path = require('path');
const nodemailer = require('nodemailer');
const Event = require('../models/Event');
const Booking = require('../models/Booking');
const EmailLog = require('../models/EmailLog');
const { getRawMailConfig } = require('../models/Settings');
const {
  DEFAULT_REMINDER_SUBJECT,
  DEFAULT_REMINDER_BODY,
  buildTemplateVars,
  renderTemplateText,
  toPlainText,
  renderBrandedEmailHtml,
} = require('./reminderTemplate');

const LOGO_PNG_PATH = path.join(__dirname, '..', '..', 'public', 'img', 'logo.png');
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

let cachedLogoBase64 = null;
function getLogoBase64() {
  if (cachedLogoBase64 !== null) return cachedLogoBase64;
  try {
    cachedLogoBase64 = fs.existsSync(LOGO_PNG_PATH)
      ? fs.readFileSync(LOGO_PNG_PATH).toString('base64')
      : '';
  } catch {
    cachedLogoBase64 = '';
  }
  return cachedLogoBase64;
}

function createSmtpTransport(cfg) {
  if (!cfg.gmailAppPassword) return null;
  if (cfg.smtpHost) {
    return nodemailer.createTransport({
      host: cfg.smtpHost,
      port: cfg.smtpPort,
      secure: cfg.smtpPort === 465,
      auth: { user: cfg.fromEmail, pass: cfg.gmailAppPassword },
      connectionTimeout: 15000,
      greetingTimeout: 10000,
      socketTimeout: 20000,
    });
  }
  return nodemailer.createTransport({
    service: 'gmail',
    auth: { user: cfg.fromEmail, pass: cfg.gmailAppPassword },
    connectionTimeout: 15000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
  });
}

async function sendViaWebhook(cfg, { to, subject, text, html }) {
  const logoBase64 = getLogoBase64();
  const payload = {
    secret: cfg.webhookSecret || '',
    fromName: cfg.fromName,
    fromEmail: cfg.fromEmail,
    to,
    subject,
    text,
    html: html.replace(/src="cid:gmu-logo"/g, 'src="https://www.gmubookings.online/img/logo.png"'),
    htmlCid: html,
    logoCid: 'gmu-logo',
    logoBase64,
    logoMimeType: 'image/png',
  };
  const res = await fetch(cfg.webhookUrl, {
    method: 'POST',
    redirect: 'follow',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body = await res.text();
  if (!res.ok) {
    throw new Error(`Webhook error (${res.status}): ${body.slice(0, 160)}`);
  }
  try {
    const parsed = JSON.parse(body);
    if (parsed && parsed.ok === false) throw new Error(parsed.error || 'Webhook failed');
  } catch (e) {
    if (e.message && !e.message.includes('JSON')) throw e;
  }
}

async function deliverOne({ cfg, transporter, to, subject, text, html }) {
  if (cfg.webhookUrl) {
    await sendViaWebhook(cfg, { to, subject, text, html });
    return;
  }
  if (!transporter) {
    throw new Error('Email sender is not configured yet. Add your Gmail App Password (or Webhook URL) in Reminder Email settings.');
  }

  const attachments = fs.existsSync(LOGO_PNG_PATH)
    ? [{ filename: 'logo.png', path: LOGO_PNG_PATH, cid: 'gmu-logo' }]
    : [];

  await transporter.sendMail({
    from: `"${cfg.fromName}" <${cfg.fromEmail}>`,
    replyTo: cfg.fromEmail,
    to,
    subject,
    text,
    html,
    attachments,
  });
}

/**
 * Sends personalized reminder emails to a list of targets:
 * target = { email, name, booking }
 */
async function sendReminderBatch({
  event,
  targets,
  subjectTemplate,
  bodyTemplate,
  sentBy = null,
  mode = 'manual',
}) {
  const cfg = await getRawMailConfig();
  if (!cfg.webhookUrl && !cfg.gmailAppPassword) {
    const err = new Error('Email sender is not configured yet. Add the Gmail App Password for gmuniversityevents@gmail.com in Reminder Email settings (or set GMAIL_APP_PASSWORD in .env).');
    err.status = 400;
    err.expose = true;
    throw err;
  }

  const subjTpl = (subjectTemplate || cfg.subject || DEFAULT_REMINDER_SUBJECT).trim();
  const bodyTpl = (bodyTemplate || cfg.bodyTemplate || DEFAULT_REMINDER_BODY).trim();
  const transporter = cfg.webhookUrl ? null : createSmtpTransport(cfg);

  // Verify SMTP handshake upfront so an invalid App Password or blocked port fails immediately
  if (transporter) {
    try {
      await transporter.verify();
    } catch (verifyErr) {
      const timedOut = verifyErr.code === 'ETIMEDOUT' || /timeout|ETIMEDOUT|Greeting never received|ECONNREFUSED/i.test(verifyErr.message);
      const hint = timedOut
        ? `SMTP connection timed out (hosts like Render Free Tier block Gmail SMTP ports 465/587). Paste a Google Apps Script HTTPS Webhook URL in Configure Sender so emails send over HTTPS.`
        : `Gmail login failed for ${cfg.fromEmail}: ${verifyErr.message}`;
      const err = new Error(hint);
      err.status = 400;
      err.expose = true;
      throw err;
    }
  }

  const seenEmails = new Set();
  const cleanTargets = [];
  for (const t of targets || []) {
    const email = String(t?.email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(email) || seenEmails.has(email)) continue;
    seenEmails.add(email);
    cleanTargets.push({
      email,
      name: String(t?.name || '').trim(),
      booking: t?.booking || null,
    });
  }

  let sentCount = 0;
  let failedCount = 0;
  const sentBookingIds = [];
  const errors = [];

  for (const target of cleanTargets) {
    const vars = buildTemplateVars({
      event,
      booking: target.booking,
      recipientName: target.name,
      fallbackEmail: target.email,
    });
    const subject = toPlainText(renderTemplateText(subjTpl, vars)) || `Reminder: ${event.title}`;
    const renderedBody = renderTemplateText(bodyTpl, vars);
    const text = toPlainText(renderedBody);
    const html = renderBrandedEmailHtml({
      subject,
      renderedBody,
      logoSrc: 'cid:gmu-logo',
      fromEmail: cfg.fromEmail,
    });

    try {
      await deliverOne({ cfg, transporter, to: target.email, subject, text, html });
      sentCount += 1;
      if (target.booking?._id) sentBookingIds.push(target.booking._id);
    } catch (e) {
      failedCount += 1;
      if (errors.length < 10) errors.push(`${target.email}: ${e.message}`);
    }
  }

  if (transporter) transporter.close();

  const now = new Date();
  if (sentBookingIds.length) {
    await Booking.updateMany(
      { _id: { $in: sentBookingIds } },
      { $set: { reminderSentAt: now } }
    );
  }

  await EmailLog.create({
    event: event?._id || null,
    eventTitle: event?.title || '',
    sentBy,
    mode,
    subject: subjTpl,
    recipientCount: cleanTargets.length,
    sentCount,
    failedCount,
    failures: errors,
  }).catch(() => {});

  return {
    total: cleanTargets.length,
    sentCount,
    failedCount,
    sentBookingIds,
    errors,
  };
}

let autoRunInProgress = false;
async function runDueAutoReminders() {
  if (autoRunInProgress) return;
  autoRunInProgress = true;
  try {
    const cfg = await getRawMailConfig();
    if (!cfg.webhookUrl && !cfg.gmailAppPassword) return;

    const nowMs = Date.now();
    const dueCandidates = await Event.find({
      published: true,
      'autoReminder.enabled': true,
      startsAt: { $gte: new Date(nowMs - 2 * 3600 * 1000) },
    }).lean();

    for (const ev of dueCandidates) {
      const hoursBefore = Number(ev.autoReminder?.hoursBefore || 24);
      const triggerAt = new Date(ev.startsAt).getTime() - hoursBefore * 3600 * 1000;
      if (nowMs < triggerAt) continue;

      const bookings = await Booking.find({
        event: ev._id,
        reminderSentAt: null,
      })
        .populate('user', 'name email')
        .lean();

      if (!bookings.length) continue;

      const targets = bookings
        .filter((b) => b.user?.email)
        .map((b) => ({
          email: b.user.email,
          name: b.user.name,
          booking: b,
        }));

      if (!targets.length) continue;

      const res = await sendReminderBatch({
        event: ev,
        targets,
        subjectTemplate: cfg.subject,
        bodyTemplate: cfg.bodyTemplate,
        mode: 'auto',
      });

      await Event.updateOne(
        { _id: ev._id },
        {
          $set: { 'autoReminder.lastRunAt': new Date() },
          $inc: { 'autoReminder.sentCount': res.sentCount },
        }
      );
      if (res.sentCount || res.failedCount) {
        console.log(`  [AutoReminder] ${ev.title}: sent=${res.sentCount}, failed=${res.failedCount}`);
      }
    }
  } catch (err) {
    console.error('  [AutoReminder] Error:', err.message);
  } finally {
    autoRunInProgress = false;
  }
}

let schedulerStarted = false;
function startReminderScheduler() {
  if (schedulerStarted) return;
  schedulerStarted = true;
  setTimeout(() => { runDueAutoReminders(); }, 10000).unref();
  setInterval(() => { runDueAutoReminders(); }, 60 * 1000).unref();
}

module.exports = {
  sendReminderBatch,
  runDueAutoReminders,
  startReminderScheduler,
};
