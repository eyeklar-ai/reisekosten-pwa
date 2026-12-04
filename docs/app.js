import { LIMITS, emptyProfile, profileForTrip, emptyRide, emptyExpense, emptyMeal, newTrip, viennaNow, calculateRide,
  totals, tripStatus, validateTrip } from './model.js';
import { getProfile, saveProfile, getTrips, saveTrip, deleteTrip } from './storage.js';

// Fixed seasonal dates use Vienna time, independent of the device's time zone.
function updateSeasonalMotif() {
  const month = Number(viennaNow().date.slice(5, 7));
  const season = ['winter', 'fruehling', 'sommer', 'herbst'][Math.floor(month % 12 / 3)];
  if (document.documentElement.dataset.season !== season) {
    document.documentElement.dataset.season = season;
  }
}

updateSeasonalMotif();
addEventListener('pageshow', updateSeasonalMotif);
document.addEventListener('visibilitychange', updateSeasonalMotif);
setInterval(updateSeasonalMotif, 60_000);

const byId = id => document.getElementById(id);
const money = new Intl.NumberFormat('de-AT', { style: 'currency', currency: 'EUR' });
const number = new Intl.NumberFormat('de-AT');
const f = (label, options = {}) => ({ label, ...options });
const profileFields = {
  firstName: f('Vorname', { max: 80, autocomplete: 'given-name' }),
  lastName: f('Nachname', { max: 80, autocomplete: 'family-name' }),
  costCarrier: f('Kostenträger', { max: 40 })
};
const collectionFields = {
  rides: {
    title: 'Fahrt', empty: emptyRide, fields: {
      route: f('Strecke · von / bis', { max: 160, full: true }),
      vehicle: f('Fahrzeug', { options: [['', 'Bitte wählen'], ['Privat', 'Privat-Kfz'], ['Firma', 'Firmen-Kfz']] }),
      passengers: f('Anzahl Mitfahrer', { mode: 'numeric', max: 2, placeholder: '0' }),
      startKm: f('Kilometerstand bei Start', { mode: 'numeric', max: 8 }),
      endKm: f('Kilometerstand am Ende', { mode: 'numeric', max: 8 }),
      names: f('Namen der Mitfahrer (Kürzel)', { max: 160, full: true, autocapitalize: 'characters' })
    }
  },
  expenses: {
    title: 'Ausgabe', empty: emptyExpense, fields: {
      description: f('Art der Ausgabe', { max: 160, full: true }),
      outOfPocket: f('Selbst bezahlt', { mode: 'decimal', max: 11, placeholder: '0,00', currency: true }),
      companyPaid: f('Firmenkreditkarte/Rechnung', { mode: 'decimal', max: 11, placeholder: '0,00', currency: true })
    }
  },
  meals: {
    title: 'Tag', empty: emptyMeal, fields: {
      day: f('Datum', { type: 'date', full: true }),
      lunch: f('Mittagessen bezahlt durch', { max: 160 }),
      dinner: f('Abendessen bezahlt durch', { max: 160 })
    }
  }
};
const steps = [...document.querySelectorAll('.step-panel')];
const lastStep = steps.length - 1;
let stepIndex = 0;
let trip;
let savedRevision = 0;
let savedSnapshot = '';
let saveQueue = Promise.resolve();
let routeRequest = 0;
let tripToCheck;
let installPrompt;
let saveState = 'saved';
let transactionBusy = false;
let storageReady = false;
let preparedShare;
const canOpenShareMenu = typeof navigator.share === 'function';

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function control(key, spec, value, prefix) {
  const input = spec.options
    ? el('select', {}, ...spec.options.map(([value, text]) => new Option(text, value)))
    : el('input', { type: spec.type || 'text' });
  input.id = prefix + key.replaceAll('.', '-');
  if (spec.max) input.maxLength = spec.max;
  if (spec.mode) input.inputMode = spec.mode;
  if (spec.autocomplete) input.autocomplete = spec.autocomplete;
  if (spec.autocapitalize) {
    input.autocapitalize = spec.autocapitalize;
    input.spellcheck = false;
  }
  if (spec.placeholder) input.placeholder = spec.placeholder;
  input.dataset.field = key;
  input.value = value || '';
  let field = input;
  if (spec.currency) {
    input.setAttribute('aria-label', spec.label + ' in Euro');
    const symbol = el('span', { className: 'currency-symbol', textContent: '€' });
    symbol.setAttribute('aria-hidden', 'true');
    field = el('span', { className: 'currency-field' }, symbol, input);
  }
  return el('label', { className: spec.full ? 'full' : '' }, spec.label, field);
}

function showNotice(message = '', error = false) {
  byId('notice').textContent = message;
  byId('notice').dataset.error = error;
}

function setBadge(node, status) {
  node.textContent = status;
  node.dataset.state = status;
  return node;
}

function syncSummary() {
  if (!steps[lastStep].hidden) renderReview();
  setBadge(byId('edit-status'), tripStatus(trip));
  const result = totals(trip);
  byId('total-km').textContent = number.format(result.km) + ' km';
  byId('total-mileage').textContent = money.format(result.mileage / 100);
  byId('total-expenses').textContent = money.format(result.expenses / 100);
  for (const [i, row] of trip.rides.entries()) {
    const calculated = calculateRide(row);
    byId('ride-summary-' + i).textContent = calculated
      ? number.format(calculated.km) + ' km · Kilometergeld ' + money.format(calculated.reimbursementCents / 100)
      : '';
  }
}

function renderRows(key) {
  const collection = collectionFields[key];
  const rows = trip[key];
  byId(key).replaceChildren(...rows.map((entry, index) => {
    const title = collection.title + ' ' + (index + 1);
    const heading = el('div', { className: 'row-title' }, el('h3', { textContent: title }));
    if (key !== 'rides' || rows.length > 1) {
      const remove = el('button', { type: 'button', className: 'danger', textContent: 'Entfernen' });
      remove.setAttribute('aria-label', title + ' entfernen');
      remove.dataset.remove = key;
      remove.dataset.index = index;
      heading.append(remove);
    }
    const grid = el('div', { className: 'grid' }, ...Object.entries(collection.fields)
      .filter(([field]) => key !== 'rides' || index > 0 || !['startKm', 'endKm'].includes(field))
      .map(([field, spec]) => control(key + '.' + index + '.' + field, spec, entry[field], 'edit-')));
    const row = el('div', { className: 'item-row' }, heading, grid);
    if (key === 'rides') row.append(el('p', { className: 'ride-summary', id: 'ride-summary-' + index }));
    return row;
  }));
  if (key === 'rides') {
    for (const phase of ['start', 'end']) {
      const field = phase + 'Km';
      byId(phase + '-mileage').replaceChildren(control('rides.0.' + field, collection.fields[field], rows[0][field], 'edit-'));
    }
  }
  document.querySelector('[data-add="' + key + '"]').hidden = rows.length >= LIMITS[key];
  const count = byId(key + '-count');
  if (count) count.textContent = rows.length ? String(rows.length) : '';
}

function renderProfileFields(container, values, forTrip, focusField) {
  byId(container).replaceChildren(...Object.entries(profileFields).map(([field, spec]) => {
    const key = forTrip ? 'profile.' + field : field;
    return control(key, spec, values[field], forTrip ? 'edit-' : 'default-');
  }));
  if (focusField) byId('edit-profile-firstName').focus();
}

function requiredField(field) {
  return /^(startDate|startTime|endDate|endTime|purpose|destination|signDate|profile\.(firstName|lastName|costCarrier)|rides\.\d+\.(route|vehicle|startKm|endKm))$/.test(field);
}

function missingMark() {
  const marker = el('span', { className: 'missing-mark', textContent: '×' });
  marker.setAttribute('aria-hidden', 'true');
  return marker;
}

function toggleMissingMark(target, missing, before = null) {
  const marker = target.querySelector('.missing-mark');
  if (missing && !marker) target.insertBefore(missingMark(), before);
  if (!missing && marker) marker.remove();
}

function renderReview() {
  const missing = validateTrip(trip).map(({ field }) => field).filter(field => {
    const input = byId('edit-' + field.replaceAll('.', '-'));
    return input && (field.endsWith('.names') || (requiredField(field) && !input.value.trim()));
  });
  const missingSections = new Set(missing.map(field => byId('edit-' + field.replaceAll('.', '-')).closest('[data-step]')));
  const profileSummary = byId('profile-section').querySelector('summary');
  toggleMissingMark(profileSummary, missing.some(field => field.startsWith('profile.')));
  const signature = byId('edit-signDate');
  const signatureLabel = signature.closest('label');
  signatureLabel.classList.toggle('has-missing', missing.includes('signDate'));
  toggleMissingMark(signatureLabel, missing.includes('signDate'), signature);
  const formatDate = value => value ? value.split('-').reverse().join('.') : '';
  const timeAndMileage = phase => [
    [formatDate(trip[phase + 'Date']), trip[phase + 'Time']].filter(Boolean).join(' · '),
    trip.rides[0][phase + 'Km'] && trip.rides[0][phase + 'Km'] + ' km'
  ].filter(Boolean).join(' · ');
  const entries = [
    ['Reisebeginn', timeAndMileage('start')],
    ['Reiseende', timeAndMileage('end')],
    ['Reisegrund', trip.purpose],
    ['Reiseziel', trip.destination],
    ['Fahrten', trip.rides.map(ride => ride.route.trim()).filter(Boolean).join(' · ')],
    ['Ergänzungen', [trip.expenses.length && trip.expenses.length + ' ' + (trip.expenses.length === 1 ? 'Ausgabe' : 'Ausgaben'),
      trip.meals.length && trip.meals.length + ' ' + (trip.meals.length === 1 ? 'Tagesangabe' : 'Tagesangaben')].filter(Boolean).join(' · ')]
  ];
  byId('review-list').replaceChildren(...entries.map(([label, value], index) => {
    const edit = el('button', { type: 'button', className: 'quiet', textContent: 'Ändern' });
    edit.setAttribute('aria-label', label + ' ändern');
    edit.onclick = () => showStep(index, true);
    const term = el('dt', { textContent: label });
    if (missingSections.has(steps[index])) {
      term.append(' ', missingMark());
      edit.setAttribute('aria-label', label + ' ändern, Pflichtangabe fehlt');
    }
    return el('div', {}, term, el('dd', { textContent: value.trim() || '–' }), edit);
  }));
}

function showStep(index, moveFocus = false) {
  stepIndex = Math.min(lastStep, Math.max(0, index));
  steps.forEach((section, i) => { section.hidden = i !== stepIndex; });
  byId('step-count').textContent = 'Schritt ' + (stepIndex + 1) + ' von ' + steps.length;
  const progress = byId('step-progress');
  progress.max = steps.length;
  progress.value = stepIndex + 1;
  byId('step-back').hidden = stepIndex === 0;
  byId('step-next').hidden = stepIndex === lastStep;
  byId('step-next').textContent = stepIndex === lastStep - 1 ? 'Kontrolle' : 'Weiter';
  byId('remove-trip').hidden = stepIndex !== lastStep;
  if (stepIndex === lastStep) renderReview();
  if (moveFocus) {
    window.scrollTo(0, 0);
    steps[stepIndex].querySelector('h2').focus({ preventScroll: true });
  }
}

function initialStep() {
  const invalidSections = new Set(validateTrip(trip).map(({ field }) => {
    const input = byId('edit-' + field.replaceAll('.', '-'));
    return input?.closest('[data-step]');
  }));
  const first = steps.findIndex(section => invalidSections.has(section));
  return first === -1 ? lastStep : first;
}

byId('step-back').onclick = () => showStep(stepIndex - 1, true);
byId('step-next').onclick = () => showStep(stepIndex + 1, true);

function renderEditor() {
  for (const input of byId('trip-form').querySelectorAll('[data-field]')) {
    if (!input.dataset.field.includes('.')) {
      input.id = 'edit-' + input.dataset.field;
      input.value = trip[input.dataset.field];
    }
  }
  for (const [key, section] of Object.entries({ expenses: 'expenses-section', meals: 'meals-section' })) {
    byId(section).open = trip[key].length > 0;
  }
  byId('profile-section').open = false;
  renderProfileFields('trip-profile', trip.profile, true);
  Object.keys(collectionFields).forEach(renderRows);
  clearIssues();
  syncSummary();
  showStep(initialStep());
  saveState = 'saved';
}

function tripTitle(item) {
  return item.purpose.trim() || item.destination.trim() || 'Reise ohne Titel';
}

function confirmRemoval(label) {
  const dialog = byId('remove-dialog');
  if (dialog.open || transactionBusy) return Promise.resolve(false);
  byId('remove-title').textContent = label + ' entfernen?';
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'remove'), { once: true });
  });
}

function renderList(trips) {
  const sorted = [...trips].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  if (!sorted.length) {
    const empty = el('div', { className: 'empty' }, byId('empty-icon').content.cloneNode(true),
      el('h2', { textContent: 'Noch keine Dienstreisen' }),
      el('p', { textContent: 'Lege deine erste Reise über „Neue Reise“ an.' }));
    byId('trips').replaceChildren(empty);
    return;
  }
  byId('trips').replaceChildren(...sorted.map(item => {
    const status = tripStatus(item);
    const title = tripTitle(item);
    const date = item.startDate ? item.startDate.split('-').reverse().join('.') : '';
    const href = '#reise/' + item.id;
    const open = el('a', { className: 'trip-link', href },
      el('div', { className: 'trip-inline' }, el('p', { textContent: title, title }),
        el('small', { textContent: date })),
      setBadge(el('span', { className: 'badge' }), status),
      el('span', { className: 'open-trip', textContent: 'Öffnen' }));
    const pdf = el('button', { type: 'button', className: 'secondary trip-pdf', title: 'PDF erstellen' });
    pdf.append(byId('guide-pdf').querySelector('svg').cloneNode(true));
    pdf.setAttribute('aria-label', 'PDF erstellen für ' + title);
    const statusIcon = open.querySelector('.badge');
    statusIcon.title = status;
    statusIcon.setAttribute('aria-label', status);
    const feedback = el('p', { className: 'trip-share-feedback', role: 'status' });
    const share = el('button', {
      type: 'button', className: 'secondary trip-share', title: 'PDF teilen', hidden: !canOpenShareMenu
    }, byId('guide-share').querySelector('svg').cloneNode(true));
    share.setAttribute('aria-label', 'PDF teilen für ' + title);
    const exportTrip = (button, shareFeedback) => {
      if (validateTrip(item).length) {
        tripToCheck = item.id;
        location.hash = href;
        return;
      }
      feedback.textContent = '';
      return outputPdf(item, button, shareFeedback);
    };
    pdf.onclick = () => exportTrip(pdf);
    share.onclick = () => exportTrip(share, feedback);
    const remove = el('button', { type: 'button', className: 'danger trash-button', title: 'Reise löschen' });
    remove.setAttribute('aria-label', 'Reise löschen: ' + title);
    remove.append(byId('remove-trip').querySelector('svg').cloneNode(true));
    remove.onclick = async () => {
      if (!await confirmRemoval(title)) return;
      return busy(remove, async () => {
        await deleteTrip(item);
        renderList(await getTrips());
        showNotice('Reise gelöscht.');
      });
    };
    return el('div', { className: 'trip-row' }, open,
      el('div', { className: 'trip-tools' }, pdf, share, remove), feedback);
  }));
}

function queueSave() {
  const payload = structuredClone(trip);
  const snapshot = JSON.stringify(payload);
  saveState = 'pending';
  saveQueue = saveQueue.catch(() => {}).then(async () => {
    try {
      if (snapshot !== savedSnapshot) {
        payload.updatedAt = new Date().toISOString();
        await saveTrip({ ...payload, revision: savedRevision });
        savedRevision += 1;
        savedSnapshot = snapshot;
      }
      saveState = 'saved';
    } catch (error) {
      saveState = 'error';
      showNotice('Die Reise konnte nicht gespeichert werden. Prüfe den lokalen Speicher oder ob sie in einem weiteren Fenster geändert wurde.', true);
      throw error;
    }
  });
  return saveQueue;
}

function clearIssues() {
  byId('issues').hidden = true;
  byId('issues').replaceChildren();
  byId('trip-form').querySelectorAll('[aria-invalid]').forEach(node => node.removeAttribute('aria-invalid'));
}

function focusIssue(field) {
  const control = byId('edit-' + field.replaceAll('.', '-'));
  if (!control) return;
  showStep(steps.indexOf(control.closest('[data-step]')));
  const details = control.closest('details');
  if (details) details.open = true;
  control.focus();
}

function showIssues(issues) {
  showStep(lastStep);
  const container = byId('issues');
  const list = el('ul');
  for (const issue of issues) {
    const id = 'edit-' + issue.field.replaceAll('.', '-');
    const input = byId(id);
    if (input) input.setAttribute('aria-invalid', 'true');
    const link = el('a', { href: '#' + id, textContent: issue.message });
    link.onclick = event => { event.preventDefault(); focusIssue(issue.field); };
    list.append(el('li', {}, link));
  }
  container.replaceChildren(el('strong', { textContent: 'Bitte ergänze oder korrigiere diese Angaben.' }), list);
  container.hidden = false;
  container.tabIndex = -1;
  container.focus();
}

function changed() {
  preparedShare = undefined;
  byId('share-feedback').textContent = '';
  delete trip.pdfCreatedAt;
  clearIssues();
  syncSummary();
  void queueSave().catch(() => {});
}

async function route() {
  if (!storageReady) return;
  const request = ++routeRequest;
  const hash = location.hash.slice(1);
  try {
    await saveQueue.catch(() => {});
    if (request !== routeRequest) return;
    if (trip && saveState === 'error' && hash !== 'reise/' + trip.id) {
      history.replaceState(null, '', '#reise/' + trip.id);
      return;
    }
    const [trips, profile] = await Promise.all([getTrips(), hash === 'profil' ? getProfile() : undefined]);
    if (request !== routeRequest) return;
    const selected = hash.startsWith('reise/') ? trips.find(item => item.id === hash.slice(6)) : null;
    const view = selected ? 'editor' : ({ profil: 'profile', installation: 'install', anleitung: 'guide' })[hash] || 'home';
    for (const id of ['home', 'editor', 'profile', 'install', 'guide']) byId(id).hidden = id !== view;
    const feedbackSlot = byId(view === 'home' ? 'home-feedback' : 'page-feedback');
    const feedback = byId('app-feedback');
    if (feedback.parentElement !== feedbackSlot) feedbackSlot.append(feedback);
    for (const link of document.querySelectorAll('nav a')) {
      const current = ({ home: 'reisen', editor: 'reisen', profile: 'profil', install: 'installation', guide: 'anleitung' })[view];
      if (link.dataset.view === current) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    preparedShare = undefined;
    byId('share-feedback').textContent = '';
    trip = selected;
    if (view === 'home') renderList(trips);
    if (view === 'profile') renderProfileFields('default-profile', profile || emptyProfile(), false);
    if (trip) {
      savedRevision = trip.revision;
      savedSnapshot = JSON.stringify(trip);
      renderEditor();
    }
    window.scrollTo(0, 0);
    const check = trip && trip.id === tripToCheck;
    tripToCheck = undefined;
    if (check) {
      const issues = validateTrip(trip);
      if (issues.length) showIssues(issues);
    }
  } catch {
    showNotice('Die lokal gespeicherten Reisen konnten nicht geladen werden.', true);
  }
}

async function busy(button, action, errorMessage) {
  if (transactionBusy) return;
  transactionBusy = true;
  button.disabled = true;
  try {
    await action();
  } catch (error) {
    showNotice(errorMessage?.(error) || 'Der Vorgang konnte nicht gespeichert oder ausgeführt werden. Bitte versuche es erneut.', true);
  } finally {
    transactionBusy = false;
    button.disabled = false;
  }
}

byId('new-trip').onclick = event => busy(event.currentTarget, async () => {
  const draft = newTrip((await getProfile()) || emptyProfile());
  await saveTrip(draft);
  showNotice();
  location.hash = 'reise/' + draft.id;
});

function renderEmployeeName(profile) {
  const { firstName, lastName } = profileForTrip(profile);
  const name = [firstName.trim(), lastName.trim()].filter(Boolean).join(' ');
  byId('brand-subtitle').textContent = name || 'Reisekosten';
}

byId('profile-form').onsubmit = event => {
  event.preventDefault();
  const values = Object.fromEntries([...event.currentTarget.querySelectorAll('[data-field]')]
    .map(input => [input.dataset.field, input.value.trim()]));
  return busy(event.submitter, async () => {
    await saveProfile(values);
    renderEmployeeName(values);
    showNotice('Stammdaten gespeichert.');
    window.scrollTo(0, 0);
  });
};

function passengerInitials(value) {
  return value.toUpperCase().replace(/[^\p{L}\p{M}, ]/gu, '');
}

function updateTripInput(event) {
  const input = event.target;
  const field = input.dataset.field;
  if (!field || event.isComposing) return;
  const [key, index, property] = field.split('.');
  const target = property ? trip[key][index] : index ? trip[key] : trip;
  const name = property || index || key;
  if (key === 'rides' && name === 'names') {
    const value = input.value;
    const uppercase = passengerInitials(value).slice(0, input.maxLength);
    if (value !== uppercase) {
      const start = passengerInitials(value.slice(0, input.selectionStart)).length;
      const end = passengerInitials(value.slice(0, input.selectionEnd)).length;
      const direction = input.selectionDirection;
      input.value = uppercase;
      input.setSelectionRange(start, end, direction);
    }
  }
  if (target[name] === input.value) return;
  target[name] = input.value;
  changed();
}

byId('trip-form').oninput = updateTripInput;
byId('trip-form').addEventListener('compositionend', updateTripInput);

byId('trip-form').onclick = async event => {
  const button = event.target.closest('button');
  if (!button) return;
  const { add, remove, index } = button.dataset;
  if (add && trip[add].length < LIMITS[add]) {
    const rowIndex = trip[add].length;
    trip[add].push(collectionFields[add].empty());
    renderRows(add);
    changed();
    focusIssue(add + '.' + rowIndex + '.' + Object.keys(collectionFields[add].fields)[0]);
  }
  if (remove) {
    const currentTrip = trip;
    const rows = currentTrip[remove];
    const rowIndex = Number(index);
    const row = rows[rowIndex];
    if (Object.values(row).some(value => value.trim()) &&
        !await confirmRemoval(collectionFields[remove].title + ' ' + (rowIndex + 1))) return;
    if (trip !== currentTrip || rows[rowIndex] !== row) return;
    rows.splice(rowIndex, 1);
    renderRows(remove);
    changed();
    const addButton = document.querySelector('[data-add="' + remove + '"]');
    addButton.focus();
  }
};

byId('use-profile').onclick = event => busy(event.currentTarget, async () => {
  const tripId = trip.id;
  const latest = profileForTrip(await getProfile());
  if (trip?.id !== tripId) return;
  if (!Object.values(latest).some(Boolean)) return showNotice('Unter „Stammdaten“ sind noch keine Angaben gespeichert.', true);
  if (!confirm('Stammdaten für diese Reise mit den aktuellen Angaben ersetzen?')) return;
  trip.profile = latest;
  renderProfileFields('trip-profile', trip.profile, true, true);
  changed();
});

byId('trip-form').onsubmit = event => {
  event.preventDefault();
  if (stepIndex < lastStep) {
    showStep(stepIndex + 1, true);
    return;
  }
  const issues = validateTrip(trip);
  if (issues.length) return showIssues(issues);
  return busy(event.submitter, async () => {
    const tripId = trip.id;
    await queueSave();
    if (trip?.id !== tripId) return;
    clearIssues();
    syncSummary();
    showNotice('Pflichtfelder geprüft. Die Reisedaten sind lokal gespeichert.');
    window.scrollTo(0, 0);
  });
};

function outputPdf(item, button, feedback) {
  const share = Boolean(feedback);
  return busy(button, async () => {
    const isEditor = item === trip;
    const version = JSON.stringify(item);
    const draft = structuredClone(item);
    const hasChanged = () => isEditor ? JSON.stringify(trip) !== version : trip?.id === draft.id;
    let file = share && preparedShare?.version === version ? preparedShare.file : undefined;
    if (!file) {
      const { createTravelPdf, travelPdfFilename } = await import('./pdf.js');
      const bytes = await createTravelPdf(draft);
      file = new File([bytes], travelPdfFilename(draft), { type: 'application/pdf' });
    }
    if (hasChanged()) {
      showNotice('Die Reise wurde während der PDF-Erstellung geändert. Bitte erstelle das PDF erneut.', true);
      return;
    }
    if (share) {
      const data = { files: [file], title: 'Aktuelle Dienstreise' };
      if (navigator.canShare && !navigator.canShare(data)) {
        feedback.textContent = 'Dieser Browser kann keine PDFs direkt teilen. Lade die Datei über „PDF erstellen“ herunter.';
        return;
      }
      preparedShare = { version, file };
      if (navigator.userActivation?.isActive === false) {
        feedback.textContent = 'Das PDF ist bereit. Tippe noch einmal auf „PDF teilen“.';
        return;
      }
      try {
        await navigator.share(data);
      } catch (error) {
        if (error.name !== 'AbortError') {
          feedback.textContent = 'Teilen konnte nicht geöffnet werden. Versuch es erneut oder lade das PDF herunter.';
        }
        return;
      }
      preparedShare = undefined;
      // The form may have changed while the system share sheet was open.
      if (hasChanged()) return;
    }
    const pdfCreatedAt = new Date().toISOString();
    if (isEditor) {
      trip.pdfCreatedAt = pdfCreatedAt;
      try {
        await queueSave();
      } catch (error) {
        if (trip === item && trip.pdfCreatedAt === pdfCreatedAt) delete trip.pdfCreatedAt;
        throw error;
      }
      if (trip === item) syncSummary();
    } else {
      await saveTrip({ ...draft, pdfCreatedAt });
    }
    if (!share) {
      const url = URL.createObjectURL(file);
      const link = el('a', { href: url, download: file.name });
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
    showNotice(share ? 'PDF zum Teilen übergeben.' : 'PDF erstellt.');
    if (!isEditor && !byId('home').hidden) {
      const updatedTrips = await getTrips();
      if (!byId('home').hidden) renderList(updatedTrips);
    }
    window.scrollTo(0, 0);
  }, error => share
    ? 'PDF konnte nicht geteilt werden. Versuche es erneut oder lade es über „PDF erstellen“ herunter.'
    : 'PDF konnte nicht erstellt werden. ' + error.message);
}

byId('sign-today').onclick = () => {
  const today = viennaNow().date;
  if (trip.signDate === today) return;
  trip.signDate = byId('edit-signDate').value = today;
  changed();
};

function handlePdfAction(event) {
  const issues = validateTrip(trip);
  if (issues.length) return showIssues(issues);
  clearIssues();
  showNotice();
  const feedback = byId('share-feedback');
  feedback.textContent = '';
  return outputPdf(trip, event.currentTarget, event.currentTarget.id === 'share-pdf' ? feedback : undefined);
}

byId('download-pdf').onclick = handlePdfAction;
byId('share-pdf').onclick = handlePdfAction;
byId('share-pdf').hidden = !canOpenShareMenu;

byId('save-close').onclick = event => busy(event.currentTarget, async () => {
  await queueSave();
  showNotice();
  location.hash = 'reisen';
});

byId('guide-trash').append(byId('remove-trip').querySelector('svg').cloneNode(true));
byId('remove-trip').onclick = async event => {
  const button = event.currentTarget;
  const item = trip;
  if (!await confirmRemoval(tripTitle(item)) || trip !== item) return;
  return busy(button, async () => {
    await saveQueue.catch(() => {});
    if (trip !== item) return;
    await deleteTrip({ ...item, revision: savedRevision });
    trip = null;
    showNotice('Reise gelöscht.');
    location.hash = 'reisen';
  });
};

if ('serviceWorker' in navigator) {
  const updateBanner = byId('available-update');
  const reloadButton = byId('reload-app');
  let controller = navigator.serviceWorker.controller;
  let registration;
  let reloading = false;

  function showWaitingUpdate() {
    if (registration?.waiting && navigator.serviceWorker.controller) {
      updateBanner.hidden = false;
    }
  }

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    const next = navigator.serviceWorker.controller;
    if (reloading && next && next !== controller) {
      void saveQueue.then(() => location.reload()).catch(() => {
        reloading = false;
        updateBanner.hidden = false;
      });
    } else if (controller && next && next !== controller) {
      updateBanner.hidden = false;
    }
    controller = next;
    showWaitingUpdate();
  });

  function watchInstallation(worker) {
    worker?.addEventListener('statechange', showWaitingUpdate);
    showWaitingUpdate();
  }

  const registrationReady = navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
    .then(registered => {
      registration = registered;
      registration.addEventListener('updatefound', () => watchInstallation(registration.installing));
      watchInstallation(registration.installing);
      return registration;
    });

  void registrationReady.catch(() => {});

  function checkForUpdate() {
    if (!navigator.onLine || document.visibilityState !== 'visible') return;
    void registrationReady.then(async registered => {
      showWaitingUpdate();
      await registered.update();
      showWaitingUpdate();
    }).catch(() => {});
  }

  checkForUpdate();
  addEventListener('online', checkForUpdate);
  addEventListener('pageshow', checkForUpdate);
  document.addEventListener('visibilitychange', checkForUpdate);

  reloadButton.onclick = () => busy(reloadButton, async () => {
    if (reloading) return;
    await saveQueue;
    const waiting = registration?.waiting;
    if (!waiting) {
      location.reload();
      return;
    }

    reloading = true;
    try {
      waiting.postMessage({ type: 'ACTIVATE_UPDATE' });
    } catch (error) {
      reloading = false;
      throw error;
    }
  });
}

addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  installPrompt = event;
  byId('install-ready').hidden = false;
});
byId('install-button').onclick = async () => {
  if (!installPrompt) return;
  await installPrompt.prompt();
  installPrompt = undefined;
  byId('install-ready').hidden = true;
};
addEventListener('appinstalled', () => { byId('install-ready').hidden = true; });
const appMenu = byId('app-menu');
const openMenu = byId('open-menu');

function showMenu() {
  if (appMenu.open) return;
  appMenu.showModal();
  openMenu.setAttribute('aria-expanded', 'true');
}

openMenu.onclick = showMenu;

let menuSwipe;
document.addEventListener('pointerdown', event => {
  menuSwipe = undefined;
  if (appMenu.open || event.pointerType !== 'touch' || !event.isPrimary ||
      !matchMedia('(max-width: 710px)').matches ||
      event.target.closest('input, select, textarea, button, a, summary, [contenteditable]')) return;

  // Leave the outer screen edge to Android's system navigation.
  if (event.clientX >= 28 && event.clientX <= 108) {
    menuSwipe = { id: event.pointerId, x: event.clientX, y: event.clientY };
  }
}, { passive: true });

document.addEventListener('pointermove', event => {
  if (!menuSwipe || event.pointerId !== menuSwipe.id) return;
  const x = event.clientX - menuSwipe.x;
  const y = Math.abs(event.clientY - menuSwipe.y);
  if (x >= 48 && x >= 2 * y) {
    menuSwipe = undefined;
    showMenu();
  } else if (x < -12 || y > 24) {
    menuSwipe = undefined;
  }
}, { passive: true });

function endMenuSwipe(event) {
  if (event.pointerId === menuSwipe?.id) menuSwipe = undefined;
}

document.addEventListener('pointerup', endMenuSwipe, { passive: true });
document.addEventListener('pointercancel', endMenuSwipe, { passive: true });

byId('close-menu').onclick = () => appMenu.close();
appMenu.addEventListener('close', () => openMenu.setAttribute('aria-expanded', 'false'));
appMenu.addEventListener('click', event => {
  if (event.target.closest('a')) {
    appMenu.close();
    return;
  }
  if (event.target !== appMenu) return;
  const bounds = appMenu.getBoundingClientRect();
  if (event.clientX < bounds.left || event.clientX > bounds.right ||
      event.clientY < bounds.top || event.clientY > bounds.bottom) appMenu.close();
});

document.querySelector('.skip').onclick = event => {
  event.preventDefault();
  byId('main').focus();
  window.scrollTo(0, 0);
};
addEventListener('hashchange', route);

try {
  renderEmployeeName(await getProfile());
  storageReady = true;
  await route();
} catch {
  showNotice('Lokaler Speicher ist in diesem Browser nicht verfügbar. Öffne die App in einem Browser mit aktiviertem Website-Speicher.', true);
}

const themeChoice = byId('theme-choice');
const systemTheme = matchMedia('(prefers-color-scheme: dark)');
function applyTheme(mode) {
  document.documentElement.dataset.theme = mode;
  themeChoice.value = mode;
  const dark = mode === 'dark' || (mode === 'system' && systemTheme.matches);
  document.querySelector('meta[name="theme-color"]').content = dark ? '#12111B' : '#302070';
}
let initialTheme = 'system';
try { initialTheme = localStorage.getItem('reisekosten-theme') || 'system'; } catch {}
if (!['system','light','dark'].includes(initialTheme)) initialTheme = 'system';
applyTheme(initialTheme);
themeChoice.addEventListener('change', () => {
  applyTheme(themeChoice.value);
  try { localStorage.setItem('reisekosten-theme', themeChoice.value); } catch {}
});
systemTheme.addEventListener('change', () => applyTheme(themeChoice.value));

// Hide installation entry when running as an installed app.
const installMenu = document.querySelector(".menu-install");
const installedMode = matchMedia("(display-mode: standalone), (display-mode: fullscreen), (display-mode: minimal-ui)");
function syncInstallMenu() { if (installMenu) installMenu.hidden = installedMode.matches || navigator.standalone === true; }
syncInstallMenu();
installedMode.addEventListener("change", syncInstallMenu);
addEventListener("appinstalled", () => { if (installMenu) installMenu.hidden = true; });
