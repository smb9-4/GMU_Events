const DEFAULT_FROM_NAME = 'GMU Events Team';
const DEFAULT_FROM_EMAIL = 'gmuniversityevents@gmail.com';
const DEFAULT_REMINDER_SUBJECT = 'Reminder: {{event_name}} — Your Seat {{seat_number}} at {{venue}}';
const DEFAULT_REMINDER_BODY = `Dear {{student_name}},

Greetings from GMU Events!

This is a friendly reminder that you have successfully booked your seat for the upcoming event. Here are your booking details:

**Event Details**

- **Event Name:** {{event_name}}
- **Event Date:** {{event_date}}
- **Start Time:** {{start_time}}
- **Venue:** {{venue}}
- **Seat Number:** {{seat_number}}
- **Booking ID:** {{booking_id}}

**A Few Important Reminders:**

- Please arrive at the venue at least 15 minutes before the event begins.
- Keep your booking confirmation or QR code ready for entry verification.
- Ensure that you occupy only your assigned seat.
- Follow the event guidelines and instructions provided by the organizers.

We look forward to welcoming you and hope you have a wonderful experience!

Best Regards,
**GMU Events Team**
GM University`;

const PLACEHOLDERS = [
  '{{student_name}}',
  '{{event_name}}',
  '{{event_date}}',
  '{{start_time}}',
  '{{venue}}',
  '{{seat_number}}',
  '{{booking_id}}',
];

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

function formatEventDateIST(date) {
  if (!date) return '-';
  return new Date(date).toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function formatEventTimeIST(date) {
  if (!date) return '-';
  return new Date(date).toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

function formatBookingId(booking) {
  if (!booking) return 'Manual Invitation';
  if (booking.ticketCode) {
    return String(booking.ticketCode).toUpperCase().match(/.{1,6}/g)?.join(' ') || String(booking.ticketCode).toUpperCase();
  }
  return String(booking._id || booking.id || '-');
}

function buildTemplateVars({ event, booking, recipientName, fallbackEmail }) {
  return {
    student_name: recipientName || booking?.user?.name || (fallbackEmail ? fallbackEmail.split('@')[0] : 'Participant'),
    event_name: event?.title || 'GM University Event',
    event_date: formatEventDateIST(event?.startsAt),
    start_time: formatEventTimeIST(event?.startsAt),
    venue: event?.venue || 'Hallama Auditorium',
    seat_number: booking?.seatId || 'Not Assigned',
    booking_id: formatBookingId(booking),
  };
}

function renderTemplateText(template, vars) {
  return String(template || '').replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, key) => {
    return key in vars ? String(vars[key] ?? '') : '';
  });
}

function toPlainText(renderedMarkdown) {
  return String(renderedMarkdown || '').replace(/\*\*(.*?)\*\*/g, '$1').trim();
}

function formatInlineHtml(text) {
  return escapeHtml(text).replace(/\*\*(.+?)\*\*/g, '<strong style="color:#1b1114;font-weight:700;">$1</strong>');
}

function bodyToHtmlBlocks(renderedText) {
  const lines = String(renderedText || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i].trim();
    if (!line) {
      i += 1;
      continue;
    }

    if (/^[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*]\s+/, ''));
        i += 1;
      }
      const hasKeyVals = items.every((item) => /^\*\*[^*]+:\*\*/.test(item));
      if (hasKeyVals) {
        const rows = items.map((item) => {
          const m = item.match(/^\*\*([^*]+):\*\*\s*(.*)$/);
          return `
            <tr>
              <td style="padding:7px 12px;font-size:13.5px;color:#6c5358;font-weight:600;width:38%;border-bottom:1px solid #f0e3d6;">${escapeHtml(m[1])}</td>
              <td style="padding:7px 12px;font-size:14px;color:#1b1114;font-weight:700;border-bottom:1px solid #f0e3d6;">${formatInlineHtml(m[2])}</td>
            </tr>`;
        }).join('');
        out.push(`
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:12px 0 18px;background:#fcf7ef;border:1px solid #eadcc6;border-left:4px solid #6b1d28;border-radius:10px;border-collapse:separate;overflow:hidden;">
            ${rows}
          </table>`);
      } else {
        const lis = items.map((item) => `<li style="margin:0 0 8px;color:#332428;font-size:14.5px;line-height:1.6;">${formatInlineHtml(item)}</li>`).join('');
        out.push(`<ul style="margin:8px 0 18px;padding-left:20px;">${lis}</ul>`);
      }
      continue;
    }

    if (/^\*\*[^*]+\*\*$/.test(line)) {
      const heading = line.slice(2, -2).trim();
      out.push(`<h3 style="margin:20px 0 8px;font-size:15.5px;font-weight:800;color:#6b1d28;letter-spacing:0.02em;text-transform:uppercase;">${escapeHtml(heading)}</h3>`);
      i += 1;
      continue;
    }

    const paraLines = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (!cur || /^[-*]\s+/.test(cur) || /^\*\*[^*]+\*\*$/.test(cur)) break;
      paraLines.push(formatInlineHtml(cur));
      i += 1;
    }
    out.push(`<p style="margin:0 0 14px;font-size:15px;line-height:1.68;color:#2c1e22;">${paraLines.join('<br>')}</p>`);
  }

  return out.join('');
}

function renderBrandedEmailHtml({ subject, renderedBody, logoSrc = 'cid:gmu-logo', fromEmail = DEFAULT_FROM_EMAIL }) {
  const contentHtml = bodyToHtmlBlocks(renderedBody);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background:#f4efea;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4efea;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:#ffffff;border-radius:18px;overflow:hidden;border:1px solid #e7d9cc;box-shadow:0 12px 34px rgba(34,8,13,0.10);">
          <tr>
            <td align="center" style="background:linear-gradient(155deg,#4f131d 0%,#26070d 100%);padding:26px 24px 22px;border-bottom:4px solid #e9c46a;">
              <img src="${escapeHtml(logoSrc)}" alt="GM University" width="76" style="display:block;width:76px;height:auto;margin:0 auto 12px;border-radius:10px;">
              <div style="font-size:20px;font-weight:800;letter-spacing:0.06em;color:#e9c46a;text-transform:uppercase;">GM University Events</div>
              <div style="font-size:12px;color:#f3e6d3;margin-top:4px;letter-spacing:0.04em;">Official Event Reminder · Hallama Auditorium</div>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 28px 18px;">
              ${contentHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:16px 28px 22px;background:#faf5ef;border-top:1px solid #efe4d8;text-align:center;">
              <div style="font-size:12.5px;color:#6c5358;line-height:1.5;">
                Sent by <strong>GMU Events Team</strong> · <a href="mailto:${escapeHtml(fromEmail)}" style="color:#6b1d28;text-decoration:none;">${escapeHtml(fromEmail)}</a>
              </div>
              <div style="font-size:11.5px;color:#8f787d;margin-top:4px;">
                <a href="https://www.gmubookings.online" style="color:#6b1d28;text-decoration:none;font-weight:600;">www.gmubookings.online</a> · GM University
              </div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

module.exports = {
  DEFAULT_FROM_NAME,
  DEFAULT_FROM_EMAIL,
  DEFAULT_REMINDER_SUBJECT,
  DEFAULT_REMINDER_BODY,
  PLACEHOLDERS,
  formatEventDateIST,
  formatEventTimeIST,
  formatBookingId,
  buildTemplateVars,
  renderTemplateText,
  toPlainText,
  renderBrandedEmailHtml,
};
