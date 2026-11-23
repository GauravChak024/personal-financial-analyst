// API keys, in Windows Credential Manager.
import { Entry } from '@napi-rs/keyring';

const SERVICE = 'personal-financial-analyst';

export const keyringSecrets = {
  place: 'Windows Credential Manager',
  set(account, value) { new Entry(SERVICE, account).setPassword(value); },
  get(account) {
    try { return new Entry(SERVICE, account).getPassword() ?? null; } catch { return null; }
  },
  delete(account) {
    try { new Entry(SERVICE, account).deletePassword(); } catch { /* already gone */ }
  },
};

/** Forgotten on restart. For tests. */
export function memorySecrets() {
  const m = new Map();
  return {
    place: 'memory, until the app restarts',
    set: (a, v) => m.set(a, v),
    get: (a) => m.get(a) ?? null,
    delete: (a) => m.delete(a),
    _map: m,
  };
}
