/* Admin Global Settings: Manage Seats (Global Locks) + UI Customizations (Login Slides) */

let globalSettings = null;
let globalMap = null;
let draftSlides = [];
let settingsSubTab = 'seats';
let emEvents = [];
let emParticipants = [];
let emSelectedIds = new Set();
let emTargetMode = 'all';
let emLastFocusedField = null;

function bindGlobalSettings() {
  const tabs = $('settingsTabs');
  if (!tabs) return;
  tabs.addEventListener('click', (e) => {
    const t = e.target.closest('.tab');
    if (t) showSettingsTab(t.dataset.stab);
  });

  $('gLockRowBtn').onclick = () => globalRowAction(true);
  $('gUnlockRowBtn').onclick = () => globalRowAction(false);
  $('gClearAllBtn').onclick = clearAllGlobalSeats;

  bindReminderEmailControls();

  $('addSlideBtn').onclick = () => {
    readSlideInputs();
    if (draftSlides.length >= 10) return toast('Maximum 10 slides allowed.', 'err');
    draftSlides.push({
      image: '/img/event-tedx-1.png',
      category: 'University Events',
      title: 'New Highlight.',
      date: 'GM University Campus',
      description: '',
    });
    renderSlidesEditor();
  };

  $('resetSlidesBtn').onclick = async () => {
    const ok = await confirmBox(
      'Reset login slides to default?',
      '<p>This restores the original 4 GM University showcase images and text on the login page.</p>',
      'Reset to default',
      'btn-danger'
    );
    if (!ok) return;
    try {
      const r = await API.put('/api/admin/settings/slides', { reset: true });
      globalSettings.loginSlides = r.loginSlides;
      draftSlides = r.loginSlides.map((s) => ({ ...s }));
      renderSlidesEditor();
      toast('Login slides reset to default', 'ok');
    } catch (e) {
      toast(e.message, 'err');
    }
  };

  $('previewSlidesBtn').onclick = () => {
    readSlideInputs();
    for (let i = 0; i < draftSlides.length; i++) {
      if (!draftSlides[i].image) return toast(`Slide #${i + 1} needs an image.`, 'err');
    }
    openSlidesPreviewModal();
  };
}

async function loadSettings() {
  try {
    const [settingsRes, eventsRes] = await Promise.all([
      API.get('/api/admin/settings'),
      API.get('/api/events'),
    ]);
    globalSettings = settingsRes;
    emEvents = eventsRes?.events || [];
    draftSlides = (globalSettings.loginSlides || []).map((s) => ({ ...s }));

    $('gRowSelect').innerHTML = globalSettings.layout.rows
      .map((r) => `<option value="${r.label}">Row ${r.label}</option>`)
      .join('');
    $('gSeatLegend').innerHTML = legendHtml(['available', 'locked']);

    const mapHost = $('globalSeatMap');
    mapHost.innerHTML = '';
    mapHost.className = '';
    globalMap = new SeatMap(mapHost, {
      layout: globalSettings.layout,
      onSeatTap: onGlobalSeatTap,
      mode: 'admin',
    });

    renderGlobalSeats();
    renderSlidesEditor();
    await renderEmailSettingsSection();
    showSettingsTab(settingsSubTab);
  } catch (e) {
    toast(e.message, 'err');
  }
}

function showSettingsTab(tab) {
  settingsSubTab = tab;
  document.querySelectorAll('#settingsTabs .tab').forEach((t) => t.classList.toggle('active', t.dataset.stab === tab));
  ['seats', 'ui', 'email'].forEach((x) => $('stab-' + x).classList.toggle('hidden', x !== tab));
  if (tab === 'seats' && globalMap) {
    requestAnimationFrame(() => { if (!globalMap.userMoved) globalMap.fit(); });
  }
}

function renderGlobalSeats() {
  if (!globalSettings || !globalMap) return;
  const locked = new Set(globalSettings.globalLockedSeats || []);
  const st = {};
  for (const row of globalSettings.layout.rows) {
    for (const seat of row.seats) {
      st[seat.id] = locked.has(seat.id) ? 'locked' : 'available';
    }
  }
  globalMap.setStatuses(st);
  const count = locked.size;
  $('gLockCountPill').textContent = count ? `${count} ${count === 1 ? 'seat' : 'seats'} locked globally` : 'No seats locked globally';
  $('gLockCountPill').className = `pill ${count ? 'red' : 'green'}`;
}

async function onGlobalSeatTap(id, el) {
  const lock = el.dataset.st !== 'locked';
  try {
    const r = await API.post('/api/admin/settings/seats', { seatIds: [id], lock });
    globalSettings.globalLockedSeats = r.globalLockedSeats;
    renderGlobalSeats();
    toast(`${id} ${lock ? 'locked across all events' : 'unlocked globally'}`, 'ok');
  } catch (e) {
    toast(e.message, 'err');
  }
}

async function globalRowAction(lock) {
  const row = $('gRowSelect').value;
  try {
    const r = await API.post('/api/admin/settings/seats', { row, lock });
    globalSettings.globalLockedSeats = r.globalLockedSeats;
    renderGlobalSeats();
    toast(`Row ${row} ${lock ? 'locked across all events' : 'unlocked globally'}`, 'ok');
  } catch (e) {
    toast(e.message, 'err');
  }
}

async function clearAllGlobalSeats() {
  if (!globalSettings?.globalLockedSeats?.length) return toast('No globally locked seats to clear.');
  const ok = await confirmBox(
    'Unlock all globally locked seats?',
    `<p>All ${globalSettings.globalLockedSeats.length} maintenance/damaged seat locks will be removed across all events.</p>`,
    'Unlock all',
    'btn-spot'
  );
  if (!ok) return;
  try {
    const r = await API.post('/api/admin/settings/seats', { clearAll: true });
    globalSettings.globalLockedSeats = r.globalLockedSeats;
    renderGlobalSeats();
    toast('All global seat locks cleared', 'ok');
  } catch (e) {
    toast(e.message, 'err');
  }
}

/* ---------------- UI Customizations (Login Slideshow) ---------------- */
function readSlideInputs() {
  draftSlides = draftSlides.map((s, i) => ({
    ...s,
    category: document.querySelector(`[data-sl-cat="${i}"]`)?.value || '',
    title: document.querySelector(`[data-sl-title="${i}"]`)?.value || '',
    date: document.querySelector(`[data-sl-date="${i}"]`)?.value || '',
    description: document.querySelector(`[data-sl-desc="${i}"]`)?.value || '',
    position: document.querySelector(`[data-sl-pos="${i}"]`)?.value || 'center',
    hoverEffect: document.querySelector(`[data-sl-hover="${i}"]`)?.value || 'zoom',
    pinned: Boolean(document.querySelector(`[data-sl-pin="${i}"]`)?.checked),
  }));
}

function renderSlidesEditor() {
  const box = $('slidesEditorList');
  if (!box) return;
  box.innerHTML = draftSlides.map((s, i) => `
    <div class="wizard-item-card" data-sl-card="${i}">
      <div class="wizard-item-head">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <span class="pill spot">Slide #${i + 1}</span>
          <label class="check" style="margin:0;font-size:13px">
            <input type="checkbox" data-sl-pin="${i}" ${s.pinned ? 'checked' : ''}> Pin as primary login background
          </label>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          ${i > 0 ? `<button type="button" class="btn sm" data-sl-up="${i}">Move Up</button>` : ''}
          ${i < draftSlides.length - 1 ? `<button type="button" class="btn sm" data-sl-down="${i}">Move Down</button>` : ''}
          ${draftSlides.length > 1 ? `<button type="button" class="btn sm btn-danger" data-sl-rm="${i}">Remove</button>` : ''}
        </div>
      </div>

      <div style="display:grid;grid-template-columns:220px minmax(0,1fr);gap:16px;align-items:start" class="slide-editor-grid">
        <div>
          <img src="${esc(s.image)}" alt="Slide ${i + 1}" style="width:100%;aspect-ratio:16/10;object-fit:cover;object-position:${esc(s.position || 'center')};border-radius:14px;border:1px solid var(--line-2);background:#1a060b;display:block">
          <label class="btn sm block" style="margin-top:8px;cursor:pointer">
            Change Image
            <input type="file" accept="image/png,image/jpeg,image/webp" data-sl-file="${i}" class="hidden">
          </label>
        </div>
        <div style="display:grid;gap:10px">
          <div class="row2">
            <div class="field" style="margin-bottom:0">
              <label>Category label</label>
              <input class="input" data-sl-cat="${i}" value="${esc(s.category)}" placeholder="e.g. TEDx & Conferences">
            </div>
            <div class="field" style="margin-bottom:0">
              <label>Subtitle / Venue / Date</label>
              <input class="input" data-sl-date="${i}" value="${esc(s.date)}" placeholder="e.g. GM University Auditorium">
            </div>
          </div>
          <div class="row2">
            <div class="field" style="margin-bottom:0">
              <label>Image position / focus</label>
              <select class="input" data-sl-pos="${i}">
                <option value="center" ${(s.position || 'center') === 'center' ? 'selected' : ''}>Center</option>
                <option value="top" ${s.position === 'top' ? 'selected' : ''}>Top (Faces / Stage)</option>
                <option value="bottom" ${s.position === 'bottom' ? 'selected' : ''}>Bottom</option>
                <option value="left" ${s.position === 'left' ? 'selected' : ''}>Left</option>
                <option value="right" ${s.position === 'right' ? 'selected' : ''}>Right</option>
              </select>
            </div>
            <div class="field" style="margin-bottom:0">
              <label>Hover effect on login page</label>
              <select class="input" data-sl-hover="${i}">
                <option value="zoom" ${(s.hoverEffect || 'zoom') === 'zoom' ? 'selected' : ''}>Zoom &amp; Highlight on hover</option>
                <option value="brighten" ${s.hoverEffect === 'brighten' ? 'selected' : ''}>Brighten image on hover</option>
                <option value="none" ${s.hoverEffect === 'none' ? 'selected' : ''}>Static (no hover motion)</option>
              </select>
            </div>
          </div>
          <div class="field" style="margin-bottom:0">
            <label>Headline (use Enter for line break)</label>
            <textarea class="input" style="min-height:64px" data-sl-title="${i}" placeholder="Ideas worth&#10;sharing.">${esc(String(s.title || '').replace(/<br\s*\/?>/gi, '\n'))}</textarea>
          </div>
          <div class="field" style="margin-bottom:0">
            <label>Description</label>
            <input class="input" data-sl-desc="${i}" value="${esc(s.description)}" placeholder="Short sentence shown below the headline">
          </div>
        </div>
      </div>
    </div>`).join('');

  box.querySelectorAll('[data-sl-pin]').forEach((chk) => {
    chk.onchange = () => {
      const idx = Number(chk.dataset.slPin);
      const checked = chk.checked;
      readSlideInputs();
      draftSlides.forEach((sl, j) => { sl.pinned = checked && j === idx; });
      renderSlidesEditor();
    };
  });

  box.querySelectorAll('[data-sl-pos]').forEach((sel) => {
    sel.onchange = () => { readSlideInputs(); renderSlidesEditor(); };
  });

  box.querySelectorAll('[data-sl-file]').forEach((inp) => {
    inp.onchange = async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      readSlideInputs();
      try {
        draftSlides[Number(inp.dataset.slFile)].image = await resizeImage(f, 1600);
        renderSlidesEditor();
      } catch (ex) {
        toast(ex.message, 'err');
      }
    };
  });

  box.querySelectorAll('[data-sl-up]').forEach((b) => {
    b.onclick = () => {
      readSlideInputs();
      const idx = Number(b.dataset.slUp);
      [draftSlides[idx - 1], draftSlides[idx]] = [draftSlides[idx], draftSlides[idx - 1]];
      renderSlidesEditor();
    };
  });

  box.querySelectorAll('[data-sl-down]').forEach((b) => {
    b.onclick = () => {
      readSlideInputs();
      const idx = Number(b.dataset.slDown);
      [draftSlides[idx], draftSlides[idx + 1]] = [draftSlides[idx + 1], draftSlides[idx]];
      renderSlidesEditor();
    };
  });

  box.querySelectorAll('[data-sl-rm]').forEach((b) => {
    b.onclick = () => {
      readSlideInputs();
      draftSlides.splice(Number(b.dataset.slRm), 1);
      renderSlidesEditor();
    };
  });
}

function formatSlideTitleHtml(t) {
  return esc(String(t || '').replace(/<br\s*\/?>/gi, '\n')).replace(/\n/g, '<br>');
}

function openSlidesPreviewModal() {
  let idx = 0;
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `
    <div class="modal" role="dialog" aria-modal="true" style="max-width:860px;width:100%">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px">
        <div>
          <h3>Login Page Slideshow Preview</h3>
          <p class="muted small">Inspect every slide before permitting it to go live on the login page.</p>
        </div>
        <span class="pill spot" id="pvCounter">Slide 1 of ${draftSlides.length}</span>
      </div>

      <div class="pv-showcase" style="position:relative;border-radius:20px;overflow:hidden;border:1px solid var(--line-2);height:380px;background:#14050a">
        <div id="pvBg" style="position:absolute;inset:0;background-size:cover;background-position:center;transition:background-image .3s ease"></div>
        <div style="position:absolute;inset:0;background:linear-gradient(180deg,rgba(20,5,10,.35) 0%,rgba(20,5,10,.25) 45%,rgba(20,5,10,.92) 100%)"></div>
        <div style="position:relative;z-index:2;height:100%;display:flex;flex-direction:column;justify-content:flex-end;padding:28px">
          <p id="pvCat" style="font-size:12px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:var(--spot);margin-bottom:8px"></p>
          <h2 id="pvTitle" style="font-family:var(--display);font-weight:900;font-size:44px;line-height:.95;color:#fff"></h2>
          <p id="pvDate" style="margin-top:10px;font-size:13px;color:#e6dcd6"></p>
          <p id="pvDesc" style="margin-top:8px;font-size:14.5px;color:#d0c4bf;max-width:52ch"></p>
        </div>
        <div style="position:absolute;right:18px;bottom:18px;z-index:3;display:flex;gap:8px">
          <button type="button" class="showcase-arrow" id="pvPrev" aria-label="Previous">&#8592;</button>
          <button type="button" class="showcase-arrow" id="pvNext" aria-label="Next">&#8594;</button>
        </div>
      </div>

      <div class="modal-actions" style="margin-top:18px">
        <button type="button" class="btn btn-ghost" id="pvBackBtn">Back to Edit</button>
        <button type="button" class="btn btn-spot" id="pvPublishBtn">Permit &amp; Publish to Login Page</button>
      </div>
    </div>`;

  const renderSlide = () => {
    const s = draftSlides[idx];
    back.querySelector('#pvCounter').textContent = `Slide ${idx + 1} of ${draftSlides.length}${s.pinned ? ' (Pinned)' : ''}`;
    const bgEl = back.querySelector('#pvBg');
    bgEl.style.backgroundImage = `url("${s.image}")`;
    bgEl.style.backgroundPosition = s.position || 'center';
    back.querySelector('#pvCat').textContent = s.category || '';
    back.querySelector('#pvTitle').innerHTML = formatSlideTitleHtml(s.title);
    back.querySelector('#pvDate').textContent = s.date || '';
    back.querySelector('#pvDesc').textContent = s.description || '';
  };

  back.querySelector('#pvPrev').onclick = () => { idx = (idx - 1 + draftSlides.length) % draftSlides.length; renderSlide(); };
  back.querySelector('#pvNext').onclick = () => { idx = (idx + 1) % draftSlides.length; renderSlide(); };
  back.querySelector('#pvBackBtn').onclick = () => back.remove();
  back.addEventListener('click', (e) => { if (e.target === back) back.remove(); });

  back.querySelector('#pvPublishBtn').onclick = async () => {
    const btn = back.querySelector('#pvPublishBtn');
    btn.disabled = true;
    btn.textContent = 'Publishing…';
    try {
      const r = await API.put('/api/admin/settings/slides', { slides: draftSlides });
      globalSettings.loginSlides = r.loginSlides;
      draftSlides = r.loginSlides.map((s) => ({ ...s }));
      renderSlidesEditor();
      back.remove();
      toast('Login slideshow updated!', 'ok');
    } catch (e) {
      btn.disabled = false;
      btn.textContent = 'Permit & Publish to Login Page';
      toast(e.message, 'err');
    }
  };

  renderSlide();
  document.body.appendChild(back);
}

/* ---------------- Reminder Emails ---------------- */
function bindReminderEmailControls() {
  if (!$('stab-email')) return;

  ['emSubject', 'emBody'].forEach((id) => {
    const el = $(id);
    if (el) el.addEventListener('focus', () => { emLastFocusedField = el; });
  });

  $('emToggleConnBtn').onclick = () => {
    $('emConnPanel').classList.toggle('hidden');
  };

  if ($('emCopyScriptBtn')) {
    $('emCopyScriptBtn').onclick = async () => {
      try {
        await navigator.clipboard.writeText($('emAppsScriptCode').textContent);
        toast('Apps Script copied to clipboard', 'ok');
      } catch {
        toast('Select and copy the code manually', 'err');
      }
    };
  }

  $('emSaveConnBtn').onclick = async () => {
    const btn = $('emSaveConnBtn');
    btn.disabled = true;
    try {
      const payload = {
        fromName: $('emFromName').value.trim(),
        fromEmail: $('emFromEmail').value.trim(),
        webhookUrl: $('emWebhookUrl').value.trim(),
      };
      const pass = $('emAppPass').value.trim();
      if (pass) payload.gmailAppPassword = pass;
      const r = await API.put('/api/admin/settings/email', payload);
      globalSettings.reminderEmail = r.reminderEmail;
      $('emAppPass').value = '';
      paintSenderConfig();
      toast('Sender connection saved', 'ok');
    } catch (e) {
      toast(e.message, 'err');
    } finally {
      btn.disabled = false;
    }
  };

  $('emClearPassBtn').onclick = async () => {
    try {
      const r = await API.put('/api/admin/settings/email', { clearAppPassword: true, clearWebhook: true });
      globalSettings.reminderEmail = r.reminderEmail;
      $('emAppPass').value = '';
      $('emWebhookUrl').value = '';
      paintSenderConfig();
      toast('Saved credentials cleared', 'ok');
    } catch (e) {
      toast(e.message, 'err');
    }
  };

  $('emSendTestBtn').onclick = async () => {
    const eventId = $('emEventSelect').value;
    const testEmail = $('emTestAddr').value.trim();
    if (!eventId) return toast('Please create or select an event first.', 'err');
    if (!testEmail) return toast('Enter a test email address first.', 'err');
    const btn = $('emSendTestBtn');
    btn.disabled = true;
    btn.textContent = 'Sending…';
    try {
      await API.post('/api/admin/email/send', {
        eventId,
        testEmail,
        subject: $('emSubject').value,
        bodyTemplate: $('emBody').value,
      });
      toast(`Test email sent to ${testEmail}`, 'ok');
      await refreshEmailLogsOnly();
    } catch (e) {
      toast(e.message, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Send Test Email';
    }
  };

  $('emEventSelect').onchange = () => loadReminderRecipients($('emEventSelect').value);
  $('emRefreshRecipBtn').onclick = () => loadReminderRecipients($('emEventSelect').value);

  $('emSaveAutoBtn').onclick = async () => {
    const eventId = $('emEventSelect').value;
    if (!eventId) return toast('Select an event first.', 'err');
    const enabled = $('emAutoEnabled').checked;
    const hoursBefore = Number($('emAutoHours').value);
    const btn = $('emSaveAutoBtn');
    btn.disabled = true;
    try {
      const r = await API.put(`/api/admin/events/${eventId}/auto-reminder`, { enabled, hoursBefore });
      paintAutoReminder(r.autoReminder);
      toast(enabled ? `Auto-reminder set for ${r.autoReminder.hoursBefore}h before start` : 'Auto-reminder turned OFF', 'ok');
    } catch (e) {
      toast(e.message, 'err');
    } finally {
      btn.disabled = false;
    }
  };

  $('emModeBtns').addEventListener('click', (e) => {
    const btn = e.target.closest('.email-mode-btn');
    if (!btn) return;
    emTargetMode = btn.dataset.mode;
    document.querySelectorAll('#emModeBtns .email-mode-btn').forEach((b) => {
      b.classList.toggle('active', b === btn);
    });
    $('emSpecificWrap').classList.toggle('hidden', emTargetMode !== 'selected');
    updateRecipientCountPill();
  });

  $('emRecipSearch').addEventListener('input', renderRecipientChecklist);
  $('emManualEmails').addEventListener('input', updateRecipientCountPill);

  $('emPickAllBtn').onclick = () => {
    emParticipants.filter((p) => p.email).forEach((p) => emSelectedIds.add(p.bookingId));
    renderRecipientChecklist();
    updateRecipientCountPill();
  };
  $('emPickUnremindedBtn').onclick = () => {
    emSelectedIds.clear();
    emParticipants.filter((p) => p.email && !p.reminderSentAt).forEach((p) => emSelectedIds.add(p.bookingId));
    renderRecipientChecklist();
    updateRecipientCountPill();
  };
  $('emPickNoneBtn').onclick = () => {
    emSelectedIds.clear();
    renderRecipientChecklist();
    updateRecipientCountPill();
  };

  $('emSaveTplBtn').onclick = async () => {
    const btn = $('emSaveTplBtn');
    btn.disabled = true;
    try {
      const r = await API.put('/api/admin/settings/email', {
        subject: $('emSubject').value,
        bodyTemplate: $('emBody').value,
      });
      globalSettings.reminderEmail = r.reminderEmail;
      toast('Email template saved', 'ok');
    } catch (e) {
      toast(e.message, 'err');
    } finally {
      btn.disabled = false;
    }
  };

  $('emResetTplBtn').onclick = async () => {
    const ok = await confirmBox(
      'Reset reminder email template?',
      '<p>This restores the original GM University Events reminder subject and body.</p>',
      'Reset Default',
      'btn-danger'
    );
    if (!ok) return;
    try {
      const r = await API.put('/api/admin/settings/email', { resetTemplate: true });
      globalSettings.reminderEmail = r.reminderEmail;
      $('emSubject').value = r.reminderEmail.subject;
      $('emBody').value = r.reminderEmail.bodyTemplate;
      toast('Template reset to default', 'ok');
    } catch (e) {
      toast(e.message, 'err');
    }
  };

  $('emPreviewBtn').onclick = async () => {
    const eventId = $('emEventSelect').value;
    if (!eventId) return toast('Please create or select an event first.', 'err');
    const btn = $('emPreviewBtn');
    btn.disabled = true;
    try {
      const firstSelected = emSelectedIds.size ? [...emSelectedIds][0] : undefined;
      const pv = await API.post('/api/admin/email/preview', {
        eventId,
        bookingId: firstSelected,
        subject: $('emSubject').value,
        bodyTemplate: $('emBody').value,
      });
      openEmailPreviewModal(pv);
    } catch (e) {
      toast(e.message, 'err');
    } finally {
      btn.disabled = false;
    }
  };

  $('emSendBtn').onclick = handleSendReminderEmails;
}

function parseManualEmailCount(raw) {
  const items = String(raw || '').split(/[\s,;]+/).map((s) => s.trim()).filter((s) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s));
  return new Set(items.map((s) => s.toLowerCase())).size;
}

function paintSenderConfig() {
  const cfg = globalSettings?.reminderEmail || {};
  $('emSenderLabel').textContent = cfg.fromEmail || 'gmuniversityevents@gmail.com';
  $('emFromName').value = cfg.fromName || 'GMU Events Team';
  $('emFromEmail').value = cfg.fromEmail || 'gmuniversityevents@gmail.com';
  if (cfg.webhookUrl) $('emWebhookUrl').value = cfg.webhookUrl;

  const pill = $('emTransportPill');
  if (cfg.transportMode === 'webhook') {
    pill.className = 'pill green live';
    pill.innerHTML = '<span class="dot"></span>Ready (HTTPS Webhook)';
  } else if (cfg.transportMode === 'gmail') {
    pill.className = 'pill green live';
    pill.innerHTML = '<span class="dot"></span>Ready (Gmail SMTP)';
  } else {
    pill.className = 'pill red';
    pill.textContent = 'Setup Needed (No App Password)';
  }

  $('emAppPassHint').textContent = cfg.hasAppPassword ? '(Configured)' : '(Not set)';
  $('emClearPassBtn').classList.toggle('hidden', !(cfg.hasDbAppPassword || cfg.webhookUrl));
}

async function renderEmailSettingsSection() {
  if (!$('stab-email')) return;
  paintSenderConfig();

  const cfg = globalSettings?.reminderEmail || {};
  const defaults = globalSettings?.reminderDefaults || {};
  $('emSubject').value = cfg.subject || defaults.subject || '';
  $('emBody').value = cfg.bodyTemplate || defaults.bodyTemplate || '';

  const tokens = defaults.placeholders || [
    '{{student_name}}', '{{event_name}}', '{{event_date}}',
    '{{start_time}}', '{{venue}}', '{{seat_number}}', '{{booking_id}}',
  ];
  $('emTokenRow').innerHTML = tokens
    .map((t) => `<button type="button" class="email-token-btn" data-token="${esc(t)}">${esc(t)}</button>`)
    .join('');
  $('emTokenRow').querySelectorAll('[data-token]').forEach((b) => {
    b.onclick = () => {
      const target = emLastFocusedField || $('emBody');
      const tok = b.dataset.token;
      const start = target.selectionStart ?? target.value.length;
      const end = target.selectionEnd ?? target.value.length;
      target.value = target.value.slice(0, start) + tok + target.value.slice(end);
      target.focus();
      target.selectionStart = target.selectionEnd = start + tok.length;
    };
  });

  const sel = $('emEventSelect');
  const prevId = sel.value;
  if (!emEvents.length) {
    sel.innerHTML = '<option value="">No events found</option>';
    emParticipants = [];
    renderRecipientChecklist();
    updateRecipientCountPill();
  } else {
    sel.innerHTML = emEvents
      .map((ev) => `<option value="${esc(ev.id)}">${esc(ev.title)} · ${fmtDate(ev.startsAt, true)}</option>`)
      .join('');
    if (prevId && emEvents.some((ev) => String(ev.id) === prevId)) sel.value = prevId;
    await loadReminderRecipients(sel.value);
  }

  renderEmailLogs(globalSettings?.emailLogs || []);
}

async function loadReminderRecipients(eventId) {
  if (!eventId) return;
  try {
    const r = await API.get(`/api/admin/events/${eventId}/reminder-recipients`);
    emParticipants = r.participants || [];
    emSelectedIds = new Set(emParticipants.filter((p) => p.email && !p.reminderSentAt).map((p) => p.bookingId));

    const total = emParticipants.length;
    const unreminded = emParticipants.filter((p) => !p.reminderSentAt).length;
    $('emCntAll').textContent = total;
    $('emCntUnreminded').textContent = unreminded;
    $('emEventStats').textContent = `${total} ${total === 1 ? 'participant' : 'participants'} booked · ${unreminded} not reminded yet`;

    paintAutoReminder(r.event?.autoReminder);
    renderRecipientChecklist();
    updateRecipientCountPill();
  } catch (e) {
    toast(e.message, 'err');
  }
}

function paintAutoReminder(ar) {
  const enabled = Boolean(ar?.enabled);
  const hours = Number(ar?.hoursBefore || 24);
  $('emAutoEnabled').checked = enabled;
  $('emAutoHours').value = hours;
  const pill = $('emAutoStatusPill');
  if (enabled) {
    pill.className = 'pill green live';
    pill.innerHTML = `<span class="dot"></span>Auto: ${hours}h before start`;
  } else {
    pill.className = 'pill';
    pill.textContent = 'Auto-reminder OFF';
  }
  const bits = [];
  if (ar?.sentCount) bits.push(`${ar.sentCount} sent automatically`);
  if (ar?.lastRunAt) bits.push(`Last run: ${fmtDate(ar.lastRunAt, true)}`);
  $('emAutoMeta').textContent = bits.join(' · ') || 'Runs automatically in the background every minute when enabled.';
}

function renderRecipientChecklist() {
  const host = $('emRecipList');
  if (!host) return;
  const q = ($('emRecipSearch')?.value || '').trim().toLowerCase();
  const filtered = emParticipants.filter((p) => {
    if (!q) return true;
    return [p.name, p.email, p.seatId, p.dept].some((v) => String(v || '').toLowerCase().includes(q));
  });
  if (!filtered.length) {
    host.innerHTML = `<div class="muted small" style="padding:14px">${emParticipants.length ? 'No participants match that search.' : 'No bookings for this event yet.'}</div>`;
    return;
  }
  host.innerHTML = filtered.map((p) => {
    const checked = emSelectedIds.has(p.bookingId) ? 'checked' : '';
    const statusPill = p.reminderSentAt
      ? `<span class="pill green" title="Sent ${fmtDate(p.reminderSentAt, true)}">Reminded</span>`
      : '<span class="pill">Pending</span>';
    return `
      <label class="email-recip-row">
        <span class="email-recip-left">
          <input type="checkbox" data-rec-chk="${esc(p.bookingId)}" ${checked}>
          <span class="email-recip-meta">
            <b>${esc(p.name)} <span class="pill spot" style="padding:2px 7px;font-size:11px;margin-left:4px">${esc(p.seatId)}</span></b>
            <small>${esc(p.email || 'No email')} · ${esc(p.dept || '-')}</small>
          </span>
        </span>
        ${statusPill}
      </label>`;
  }).join('');

  host.querySelectorAll('[data-rec-chk]').forEach((chk) => {
    chk.onchange = () => {
      const id = chk.dataset.recChk;
      if (chk.checked) emSelectedIds.add(id);
      else emSelectedIds.delete(id);
      updateRecipientCountPill();
    };
  });
}

function updateRecipientCountPill() {
  let count = 0;
  if (emTargetMode === 'all') count = emParticipants.filter((p) => p.email).length;
  else if (emTargetMode === 'unreminded') count = emParticipants.filter((p) => p.email && !p.reminderSentAt).length;
  else if (emTargetMode === 'selected') count = emSelectedIds.size;
  const manualCnt = parseManualEmailCount($('emManualEmails')?.value || '');
  const total = count + manualCnt;
  $('emTargetCountPill').textContent = `${total} ${total === 1 ? 'recipient' : 'recipients'} selected`;
}

function openEmailPreviewModal(pv) {
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `
    <div class="modal" role="dialog" aria-modal="true" style="max-width:700px;width:100%">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:10px">
        <div>
          <h3>Email Preview</h3>
          <p class="muted small"><b>Subject:</b> ${esc(pv.subject)}</p>
        </div>
        <button type="button" class="btn sm btn-ghost" id="epCloseBtn">Close</button>
      </div>
      <iframe class="email-preview-frame" id="epFrame" title="Reminder email preview" sandbox="allow-same-origin"></iframe>
    </div>`;
  back.querySelector('#epFrame').srcdoc = pv.html;
  back.querySelector('#epCloseBtn').onclick = () => back.remove();
  back.addEventListener('click', (e) => { if (e.target === back) back.remove(); });
  document.body.appendChild(back);
}

async function handleSendReminderEmails() {
  const eventId = $('emEventSelect').value;
  if (!eventId) return toast('Please create or select an event first.', 'err');

  const manualEmails = $('emManualEmails').value;
  let estCount = 0;
  if (emTargetMode === 'all') estCount = emParticipants.filter((p) => p.email).length;
  else if (emTargetMode === 'unreminded') estCount = emParticipants.filter((p) => p.email && !p.reminderSentAt).length;
  else if (emTargetMode === 'selected') estCount = emSelectedIds.size;
  estCount += parseManualEmailCount(manualEmails);
  if (!estCount) return toast('Select at least one participant or enter a valid email.', 'err');

  const sender = $('emFromEmail').value.trim() || 'gmuniversityevents@gmail.com';
  const evTitle = $('emEventSelect').selectedOptions[0]?.textContent || 'Selected event';
  const ok = await confirmBox(
    `Send reminder to ${estCount} ${estCount === 1 ? 'recipient' : 'recipients'}?`,
    `<p>Event: <b>${esc(evTitle)}</b></p><p class="muted small">Emails will be sent from <b>${esc(sender)}</b> with GM University <b>logo.png</b>.</p>`,
    'Send Emails',
    'btn-spot'
  );
  if (!ok) return;

  const btn = $('emSendBtn');
  btn.disabled = true;
  btn.textContent = 'Sending Emails…';
  try {
    const r = await API.post('/api/admin/email/send', {
      eventId,
      targetMode: emTargetMode,
      bookingIds: emTargetMode === 'selected' ? [...emSelectedIds] : [],
      manualEmails,
      subject: $('emSubject').value,
      bodyTemplate: $('emBody').value,
    });
    const note = r.failedCount
      ? `Sent ${r.sentCount}, failed ${r.failedCount} (${r.errors?.[0] || ''})`
      : `Successfully sent ${r.sentCount} reminder ${r.sentCount === 1 ? 'email' : 'emails'}!`;
    toast(note, r.failedCount ? 'err' : 'ok');
    await Promise.all([loadReminderRecipients(eventId), refreshEmailLogsOnly()]);
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Send Reminder Emails';
  }
}

async function refreshEmailLogsOnly() {
  try {
    const s = await API.get('/api/admin/settings');
    globalSettings = s;
    renderEmailLogs(s.emailLogs || []);
  } catch { /* ignore */ }
}

function renderEmailLogs(logs) {
  const host = $('emLogsList');
  if (!host) return;
  if (!logs.length) {
    host.innerHTML = '<div class="muted small">No reminder emails sent yet.</div>';
    return;
  }
  host.innerHTML = logs.map((l) => `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 0;border-bottom:1px solid rgba(255,238,228,.08);flex-wrap:wrap">
      <div>
        <b>${esc(l.eventTitle || 'Event')}</b>
        <span class="pill ${l.mode === 'auto' ? 'teal' : l.mode === 'test' ? 'spot' : ''}" style="margin-left:6px">${esc(l.mode.toUpperCase())}</span>
        <div class="muted small">${esc(l.subject)}</div>
      </div>
      <div style="text-align:right">
        <span class="pill ${l.failedCount ? 'red' : 'green'}">${l.sentCount}/${l.recipientCount} sent</span>
        <div class="muted small">${fmtDate(l.createdAt, true)}</div>
      </div>
    </div>`).join('');
}
