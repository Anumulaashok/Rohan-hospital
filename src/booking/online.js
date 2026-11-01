import { caredeskEnabled, caredeskFetch, formatPaise, slotLabel } from './caredesk.js';
import { slotToMinutes } from '../data/slots.js';

const AFTERNOON_FROM = 14 * 60;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function renderLiveSlots(grid, slots, booked) {
  const all = [...slots.map((s) => ({ ...s, open: true })), ...booked.map((iso) => ({ startsAt: iso, label: slotLabel(iso), open: false }))].sort(
    (a, b) => a.startsAt.localeCompare(b.startsAt),
  );
  if (all.length === 0) {
    grid.innerHTML = '<p class="rounded-xl bg-blush px-4 py-3 text-sm text-ink/70">The doctor has no OP on this day. Please pick another date or doctor.</p>';
    return;
  }
  const summary =
    slots.length === 0
      ? '<p class="rounded-xl bg-blush px-4 py-3 text-sm font-medium text-maroon">All slots are booked on this day. Please pick another date or doctor.</p>'
      : `<p class="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink/70" aria-live="polite">
          <span class="rounded-full bg-emerald-50 px-3 py-1 font-semibold text-emerald-700 ring-1 ring-emerald-200">${plural(slots.length, 'slot')} open</span>
          <span>of ${all.length}${booked.length ? ` · ${booked.length} already booked` : ''}</span>
        </p>`;
  const groups = [
    { label: 'Morning', items: all.filter((s) => slotToMinutes(s.label) < AFTERNOON_FROM) },
    { label: 'Afternoon & evening', items: all.filter((s) => slotToMinutes(s.label) >= AFTERNOON_FROM) },
  ].filter((g) => g.items.length);
  grid.innerHTML =
    summary +
    groups
      .map((g) => {
        const open = g.items.filter((s) => s.open).length;
        return `
      <div>
        <p class="mb-2 text-sm font-medium text-ink/60">${g.label} <span class="font-normal text-ink/45">· ${open ? `${open} open` : 'full'}</span></p>
        <div class="grid grid-cols-3 gap-2 sm:grid-cols-4">
          ${g.items
            .map((s) =>
              s.open
                ? `<button type="button" class="slot-pill" data-slot="${s.label}" aria-pressed="false">${s.label}</button>`
                : `<button type="button" class="slot-pill" data-slot="${s.label}" data-booked disabled aria-pressed="false" title="Already booked" aria-label="${s.label}, already booked">${s.label}</button>`,
            )
            .join('')}
        </div>
      </div>`;
      })
      .join('');
}

/**
 * Switches the form to CareDesk-driven booking: real doctors and free slots, and payment online to confirm.
 * Any failure leaves the original WhatsApp form working as before.
 */
export async function initOnlineBooking(form, store, { showErrors, validateBooking }) {
  if (!caredeskEnabled()) return;
  let info;
  try {
    info = await caredeskFetch('/slots');
  } catch {
    return;
  }
  if (!info?.doctors?.length) return;

  const doctorField = form.querySelector('#doctor-field');
  const doctorSelect = form.querySelector('#booking-doctor');
  const grid = form.querySelector('#slot-grid');
  const payBlock = form.querySelector('#pay-online-block');
  const payButton = form.querySelector('#pay-online');
  const payLabel = form.querySelector('#pay-online-label');
  const payError = form.querySelector('#pay-online-error');
  const waLabel = form.querySelector('#booking-submit-label');
  const waHint = form.querySelector('#booking-submit-hint');

  doctorSelect.innerHTML =
    '<option value="">Choose a doctor</option>' +
    info.doctors.map((d) => `<option value="${esc(d.id)}">${esc(d.name)}${d.specialty ? ` — ${esc(d.specialty)}` : ''}</option>`).join('');
  doctorField.hidden = false;
  // "Book with Dr X" on the Doctors page links here with ?doctor=
  const wanted = new URLSearchParams(window.location.search).get('doctor');
  const preset = info.doctors.find((d) => d.id === wanted) ?? (info.doctors.length === 1 ? info.doctors[0] : null);
  if (preset) {
    doctorSelect.value = preset.id;
    store.set({ doctor: preset.id, doctorName: preset.name });
  }
  doctorSelect.addEventListener('change', () => {
    const d = info.doctors.find((x) => x.id === doctorSelect.value);
    store.set({ doctor: d?.id ?? '', doctorName: d?.name ?? '', slot: '' });
  });

  if (info.onlinePayment) {
    form.querySelector('#online-terms-text').textContent = info.terms;
    form.querySelector('#online-hold-text').textContent = `Your slot is held for ${info.holdMinutes} minutes while you pay.`;
    payBlock.hidden = false;
    waLabel.textContent = 'Pay at hospital — send request on WhatsApp';
    waHint.textContent = 'The front desk confirms your visit on WhatsApp. Pay at the hospital.';
    form.querySelector('#booking-submit').classList.replace('btn-wa', 'btn-outline');
  }
  form.querySelector('#accept-terms').addEventListener('change', (e) => store.set({ acceptTerms: e.target.checked }));

  // live slots per doctor and date; the label → instant map is what the checkout sends
  let live = new Map();
  let loadedFor = '';
  async function loadSlots({ doctor, date }) {
    const key = `${doctor}|${date}`;
    if (key === loadedFor) return;
    loadedFor = key;
    live = new Map();
    if (!doctor || !date) {
      grid.innerHTML = '<p class="rounded-xl bg-blush px-4 py-3 text-sm text-ink/70">Choose a doctor and date to see free times.</p>';
      return;
    }
    grid.innerHTML = '<p class="px-1 py-3 text-sm text-ink/60">Checking free times…</p>';
    try {
      const data = await caredeskFetch(`/slots?doctor=${encodeURIComponent(doctor)}&date=${encodeURIComponent(date)}`);
      if (loadedFor !== key) return;
      const slots = data.slots.map((s) => ({ ...s, label: slotLabel(s.startsAt) }));
      live = new Map(slots.map((s) => [s.label, s]));
      renderLiveSlots(grid, slots, data.booked ?? []);
      if (!live.has(store.get().slot)) store.set({ slot: '' });
      else store.set({});
    } catch (e) {
      if (loadedFor !== key) return;
      loadedFor = '';
      grid.innerHTML = `<p class="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">${esc(e.message)}</p>`;
    }
  }

  const onlineErrors = (state) => {
    const errors = validateBooking(state);
    if (!state.doctor) errors.doctor = 'Please choose a doctor.';
    if (state.slot && !live.has(state.slot)) errors.slot = 'Please pick one of the free times shown.';
    if (!state.acceptTerms) errors.acceptTerms = 'Please accept the payment terms to continue.';
    return errors;
  };
  // after a failed attempt, errors clear as the patient fixes them
  let showLive = false;

  store.subscribe((state) => {
    loadSlots(state);
    if (showLive) showErrors(form, onlineErrors(state));
    const chosen = live.get(state.slot);
    payLabel.textContent = chosen ? `Pay ${formatPaise(chosen.payOnlinePaise)} online to confirm` : 'Pay online to confirm';
  });

  payButton.addEventListener('click', async () => {
    const state = store.get();
    const errors = onlineErrors(state);
    showLive = Object.keys(errors).length > 0;
    showErrors(form, errors);
    payError.hidden = true;
    if (Object.keys(errors).length) {
      form.querySelector(`[data-field="${Object.keys(errors)[0]}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    payButton.disabled = true;
    payLabel.textContent = 'Holding your slot…';
    try {
      const res = await caredeskFetch('/checkout', {
        method: 'POST',
        body: {
          name: state.name.trim(),
          phone: state.phone,
          age: state.age,
          gender: state.gender,
          service: state.service,
          notes: state.notes.trim(),
          practitionerId: state.doctor,
          startsAt: live.get(state.slot).startsAt,
          acceptTerms: true,
          returnUrl: `${window.location.origin}/booking-status/`,
        },
      });
      window.location.href = res.checkoutUrl || `/booking-status/?booking=${encodeURIComponent(res.booking)}`;
    } catch (e) {
      payError.textContent = e.message;
      payError.hidden = false;
      payButton.disabled = false;
      loadedFor = '';
      loadSlots(store.get());
    }
  });
}
