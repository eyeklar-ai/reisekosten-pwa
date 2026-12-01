const name = 'dienstreise-pwa:' + new URL('./', import.meta.url).pathname;
let pending;

function database() {
  pending ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('trips', { keyPath: 'id' });
      request.result.createObjectStore('profile');
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); pending = undefined; };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Ein anderes Fenster blockiert die Datenbank.'));
  }).catch(error => { pending = undefined; throw error; });
  return pending;
}

async function transaction(storeName, mode, action) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const request = action(tx.objectStore(storeName));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error || new Error('Daten wurden in einem anderen Fenster geändert.'));
  });
}

export const getTrips = () => transaction('trips', 'readonly', store => store.getAll());
export const getProfile = () => transaction('profile', 'readonly', store => store.get('main'));
export const saveProfile = profile => transaction('profile', 'readwrite', store => store.put(profile, 'main'));
export const getTravelTemplate = () => transaction('profile', 'readonly', store => store.get('travel-template-v1'));
export const saveTravelTemplate = bytes => transaction('profile', 'readwrite', store => store.put(bytes, 'travel-template-v1'));

async function writeTrip(trip, remove = false) {
  return transaction('trips', 'readwrite', store => {
    const read = store.get(trip.id);
    read.onsuccess = () => {
      if ((read.result?.revision ?? 0) !== trip.revision || (!read.result && remove)) {
        store.transaction.abort();
        return;
      }
      if (remove) store.delete(trip.id);
      else store.put({ ...trip, revision: trip.revision + 1 });
    };
    return read;
  });
}

export const saveTrip = trip => writeTrip(trip);
export const deleteTrip = trip => writeTrip(trip, true);
