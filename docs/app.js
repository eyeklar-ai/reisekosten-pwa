import { LIMITS, emptyProfile, emptyRide, emptyExpense, emptyMeal, newTrip, viennaNow, calculateRide,
  totals, tripStatus, validateTrip } from './model.js';
import { getProfile, saveProfile, getTrips, saveTrip, deleteTrip, getTravelTemplate, saveTravelTemplate } from './storage.js';

const byId = id => document.getElementById(id);
const money = new Intl.NumberFormat('de-AT', { style: 'currency', currency: 'EUR' });
const number = new Intl.NumberFormat('de-AT');
const f = (label, options = {}) => ({ label, ...options });
const profileFields = {
  firstName: f('Vorname', { max: 80, autocomplete: 'given-name' }),
  lastName: f('Nachname', { max: 80, autocomplete: 'family-name' }),
  costCenter: f('Kostenstelle', { max: 40 }),
  costCarrier: f('Kostenträger', { max: 40 }),
  email: f('E-Mail-Adresse (optional)', { type: 'email', max: 160, autocomplete: 'email', full: true })
};
const collectionFields = {
  rides: {
    title: 'Fahrt', empty: emptyRide, fields: {
      route: f('Strecke · von / bis', { max: 160, full: true }),
      vehicle: f('Fahrzeug', { options: [['', 'Bitte wählen'], ['Privat', 'Privat-Kfz'], ['Firma', 'Firmen-Kfz']] }),
      passengers: f('Anzahl Mitfahrer', { mode: 'numeric', max: 2, placeholder: '0' }),
      startKm: f('Kilometerstand bei Start', { mode: 'numeric', max: 8 }),
      endKm: f('Kilometerstand am Ende', { mode: 'numeric', max: 8 }),
      names: f('Namen der Mitfahrer (optional)', { max: 160, full: true })
    }
  },
  expenses: {
    title: 'Ausgabe', empty: emptyExpense, fields: {
      description: f('Art der Ausgabe', { max: 160, full: true }),
      outOfPocket: f('Selbst bezahlt (€)', { mode: 'decimal', max: 11, placeholder: '0,00' }),
      companyPaid: f('Firmenkreditkarte / Rechnung (€)', { mode: 'decimal', max: 11, placeholder: '0,00' })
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
let trip;
let savedRevision = 0;
let savedSnapshot = '';
let saveQueue = Promise.resolve();
let routeRequest = 0;
let tripToCheck;
let templateReady;
let resumePdf;
let installPrompt;
let offlineReady = false;
let transactionBusy = false;
let storageReady = false;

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
  if (spec.placeholder) input.placeholder = spec.placeholder;
  input.dataset.field = key;
  input.value = value || '';
  return el('label', { className: spec.full ? 'full' : '' }, spec.label, input);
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
  setBadge(byId('edit-status'), tripStatus(trip));
  const result = totals(trip);
  byId('total-km').textContent = number.format(result.km) + ' km';
  byId('total-mileage').textContent = money.format(result.mileage / 100);
  byId('total-expenses').textContent = money.format(result.expenses / 100);
  for (const [i, row] of trip.rides.entries()) {
    const calculated = calculateRide(row);
    byId('ride-summary-' + i).textContent = calculated
      ? number.format(calculated.km) + ' km · Kilometergeld ' + money.format(calculated.reimbursementCents / 100)
      : 'Für die Berechnung bitte Fahrzeug und Kilometerstände ergänzen.';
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
      .map(([field, spec]) => control(key + '.' + index + '.' + field, spec, entry[field], 'edit-')));
    const row = el('div', { className: 'item-row' }, heading, grid);
    if (key === 'rides') row.append(el('p', { className: 'ride-summary', id: 'ride-summary-' + index }));
    return row;
  }));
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
  byId('save-state').textContent = 'Lokal gespeichert';
}

function renderList(trips) {
  const filter = byId('filter').value;
  byId('filter-label').hidden = !trips.length;
  const filtered = trips.filter(trip => filter === 'all' || tripStatus(trip) === filter)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  if (!filtered.length) {
    const empty = el('div', { className: 'empty' }, byId('empty-icon').content.cloneNode(true),
      el('h2', { textContent: trips.length ? 'Keine Reisen in dieser Ansicht' : 'Noch keine Dienstreisen' }),
      el('p', { textContent: trips.length ? 'Wähle eine andere Anzeige.' : 'Lege deine erste Reise über „Neue Reise“ an.' }));
    byId('trips').replaceChildren(empty);
    return;
  }
  byId('trips').replaceChildren(...filtered.map(item => {
    const status = tripStatus(item);
    const title = item.purpose.trim() || item.destination.trim() || 'Reise ohne Titel';
    const date = item.startDate ? item.startDate.split('-').reverse().join('.') : '';
    const href = '#reise/' + item.id;
    const open = el('a', { className: 'trip-link', href },
      el('div', {}, el('p', { textContent: title }),
        el('small', { textContent: [date, item.destination !== title ? item.destination.trim() : ''].filter(Boolean).join(' · ') })),
      setBadge(el('span', { className: 'badge' }), status),
      el('span', { className: 'open-trip', textContent: 'Öffnen' }));
    const pdf = el('button', { type: 'button', className: 'secondary trip-pdf', textContent: 'PDF erstellen' });
    pdf.setAttribute('aria-label', 'PDF erstellen für ' + title);
    pdf.onclick = () => {
      if (validateTrip(item).length) {
        tripToCheck = item.id;
        location.hash = href;
        return;
      }
      return downloadPdf(item, pdf);
    };
    return el('div', { className: 'trip-row' }, open, pdf);
  }));
}

function queueSave() {
  const payload = structuredClone(trip);
  const snapshot = JSON.stringify(payload);
  const status = byId('save-state');
  status.textContent = 'Speichert …';
  saveQueue = saveQueue.catch(() => {}).then(async () => {
    try {
      if (snapshot !== savedSnapshot) {
        payload.updatedAt = new Date().toISOString();
        await saveTrip({ ...payload, revision: savedRevision });
        savedRevision += 1;
        savedSnapshot = snapshot;
      }
      status.textContent = 'Lokal gespeichert';
    } catch (error) {
      status.textContent = 'Speichern fehlgeschlagen';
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
  const details = control.closest('details');
  if (details) details.open = true;
  control.focus();
}

function showIssues(issues) {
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
  if (trip.checkedAt) delete trip.checkedAt;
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
    if (trip && byId('save-state').textContent === 'Speichern fehlgeschlagen' && hash !== 'reise/' + trip.id) {
      history.replaceState(null, '', '#reise/' + trip.id);
      return;
    }
    const [trips, profile] = await Promise.all([getTrips(), hash === 'profil' ? getProfile() : undefined]);
    if (request !== routeRequest) return;
    const selected = hash.startsWith('reise/') ? trips.find(item => item.id === hash.slice(6)) : null;
    const view = selected ? 'editor' : ({ profil: 'profile', installation: 'install' })[hash] || 'home';
    for (const id of ['home', 'editor', 'profile', 'install']) byId(id).hidden = id !== view;
    for (const link of document.querySelectorAll('nav a')) {
      const current = ({ home: 'reisen', editor: 'reisen', profile: 'profil', install: 'installation' })[view];
      if (link.dataset.view === current) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    trip = selected;
    if (view === 'home') renderList(trips);
    if (view === 'profile') {
      renderProfileFields('default-profile', profile || emptyProfile(), false);
      renderTemplateState();
    }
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
  byId('filter').value = 'all';
  location.hash = 'reise/' + draft.id;
});

byId('filter').onchange = async () => {
  try {
    const trips = await getTrips();
    if (!byId('home').hidden) renderList(trips);
  } catch {
    showNotice('Die Reisen konnten nicht geladen werden.', true);
  }
};

byId('profile-form').onsubmit = event => {
  event.preventDefault();
  const values = Object.fromEntries([...event.currentTarget.querySelectorAll('[data-field]')]
    .map(input => [input.dataset.field, input.value.trim()]));
  return busy(event.submitter, async () => {
    await saveProfile(values);
    showNotice('Stammdaten gespeichert.');
    window.scrollTo(0, 0);
  });
};

byId('trip-form').oninput = event => {
  const field = event.target.dataset.field;
  if (!field) return;
  const [key, index, property] = field.split('.');
  const target = property ? trip[key][index] : index ? trip[key] : trip;
  target[property || index || key] = event.target.value;
  changed();
};

byId('trip-form').onclick = event => {
  const button = event.target.closest('button');
  if (!button) return;
  const { add, remove, index, now } = button.dataset;
  if (now) {
    const current = viennaNow();
    trip[now + 'Date'] = byId('edit-' + now + 'Date').value = current.date;
    trip[now + 'Time'] = byId('edit-' + now + 'Time').value = current.time;
    changed();
  }
  if (add && trip[add].length < LIMITS[add]) {
    const rowIndex = trip[add].length;
    trip[add].push(collectionFields[add].empty());
    renderRows(add);
    changed();
    focusIssue(add + '.' + rowIndex + '.' + Object.keys(collectionFields[add].fields)[0]);
  }
  if (remove) {
    const row = trip[remove][Number(index)];
    if (Object.values(row).some(value => value.trim()) &&
        !confirm(collectionFields[remove].title + ' ' + (Number(index) + 1) + ' entfernen?')) return;
    trip[remove].splice(Number(index), 1);
    renderRows(remove);
    changed();
    const addButton = document.querySelector('[data-add="' + remove + '"]');
    addButton.focus();
  }
};

byId('use-profile').onclick = event => busy(event.currentTarget, async () => {
  const tripId = trip.id;
  const latest = (await getProfile()) || emptyProfile();
  if (trip?.id !== tripId) return;
  if (!Object.values(latest).some(Boolean)) return showNotice('Unter „Stammdaten“ sind noch keine Angaben gespeichert.', true);
  if (!confirm('Stammdaten für diese Reise mit den aktuellen Angaben ersetzen?')) return;
  trip.profile = latest;
  renderProfileFields('trip-profile', trip.profile, true, true);
  changed();
});

byId('trip-form').onsubmit = event => {
  event.preventDefault();
  const issues = validateTrip(trip);
  if (issues.length) return showIssues(issues);
  return busy(event.submitter, async () => {
    const tripId = trip.id;
    trip.checkedAt = new Date().toISOString();
    await queueSave();
    if (trip?.id !== tripId) return;
    clearIssues();
    syncSummary();
    showNotice('Pflichtfelder geprüft. Die Reisedaten sind lokal gespeichert.');
    window.scrollTo(0, 0);
  });
};

function downloadPdf(item, button) {
  return busy(button, async () => {
    const isEditor = item === trip;
    const version = JSON.stringify(item);
    const draft = structuredClone(item);
    const source = await getTravelTemplate();
    if (!source) {
      openTemplateDialog(() => downloadPdf(item, button));
      return;
    }
    const { createTravelPdf, travelPdfFilename } = await import('./pdf.js');
    const bytes = await createTravelPdf(draft, source);
    if (isEditor && JSON.stringify(trip) !== version) {
      showNotice('Die Reise wurde während der PDF-Erstellung geändert. Bitte erstelle das PDF erneut.', true);
      return;
    }
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    const link = el('a', { href: url, download: travelPdfFilename(draft) });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    showNotice('PDF erstellt.');
    window.scrollTo(0, 0);
  }, error => 'PDF konnte nicht erstellt werden. ' + error.message);
}

function renderTemplateState() {
  byId('template-state').textContent = templateReady
    ? 'Das Originalformular ist auf diesem Gerät hinterlegt.'
    : 'Hinterlege das Originalformular einmal auf diesem Gerät.';
}

function openTemplateDialog(resume) {
  resumePdf = resume;
  byId('template-form').reset();
  byId('template-message').hidden = true;
  byId('template-dialog').showModal();
}

byId('configure-template').onclick = () => openTemplateDialog();
byId('template-cancel').onclick = () => byId('template-dialog').close();
byId('template-dialog').addEventListener('cancel', event => {
  if (byId('template-save').disabled) event.preventDefault();
});
byId('template-dialog').addEventListener('close', () => { resumePdf = undefined; });
byId('template-form').onsubmit = async event => {
  event.preventDefault();
  const file = byId('template-file').files[0];
  const save = byId('template-save');
  const cancel = byId('template-cancel');
  const message = byId('template-message');
  if (!file || save.disabled) return;
  save.disabled = cancel.disabled = true;
  message.hidden = true;
  let resume;
  try {
    const { maxTemplateSize, prepareTravelTemplate } = await import('./pdf.js');
    if (file.size > maxTemplateSize) throw new Error('Die ausgewählte Datei ist zu groß.');
    await saveTravelTemplate(await prepareTravelTemplate(await file.arrayBuffer()));
    templateReady = true;
    renderTemplateState();
    resume = resumePdf;
    byId('template-dialog').close();
    showNotice('Originalformular auf diesem Gerät gespeichert.');
  } catch (error) {
    message.textContent = error.message || 'Die Vorlage konnte nicht gespeichert werden.';
    message.hidden = false;
  } finally {
    save.disabled = cancel.disabled = false;
  }
  if (resume) await resume();
};

byId('sign-today').onclick = () => {
  trip.signDate = byId('edit-signDate').value = viennaNow().date;
  changed();
};

byId('download-pdf').onclick = event => {
  const issues = validateTrip(trip);
  if (issues.length) return showIssues(issues);
  clearIssues();
  return downloadPdf(trip, event.currentTarget);
};

byId('save-close').onclick = event => busy(event.currentTarget, async () => {
  await queueSave();
  showNotice('Reise gespeichert.');
  location.hash = 'reisen';
});

byId('remove-trip').onclick = event => {
  if (!confirm('Diese Reise endgültig löschen?')) return;
  return busy(event.currentTarget, async () => {
    await saveQueue.catch(() => {});
    await deleteTrip({ ...trip, revision: savedRevision });
    trip = null;
    showNotice('Reise gelöscht.');
    location.hash = 'reisen';
  });
};

function connection() {
  const node = byId('connection');
  const status = offlineReady ? (navigator.onLine ? 'Offline verfügbar' : 'Offline') : 'Offline-Cache fehlt';
  node.dataset.ready = offlineReady;
  node.querySelector('span').textContent = status;
}
addEventListener('online', connection);
addEventListener('offline', connection);
if ('serviceWorker' in navigator) {
  const ready = () => { offlineReady = Boolean(navigator.serviceWorker.controller); connection(); };
  navigator.serviceWorker.addEventListener('controllerchange', ready);
  navigator.serviceWorker.register('./sw.js').then(ready).catch(connection);
} else connection();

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
document.querySelector('.skip').onclick = event => {
  event.preventDefault();
  byId('main').focus();
  window.scrollTo(0, 0);
};
addEventListener('hashchange', route);

try {
  const [, storedTemplate] = await Promise.all([getProfile(), getTravelTemplate()]);
  templateReady = Boolean(storedTemplate);
  storageReady = true;
  await route();
} catch {
  showNotice('Lokaler Speicher ist in diesem Browser nicht verfügbar. Öffne die App in einem Browser mit aktiviertem Website-Speicher.', true);
}
