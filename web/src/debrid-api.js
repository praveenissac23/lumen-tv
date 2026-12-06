// Debrid accounts (AllDebrid / Real-Debrid): the key, and the provider's API for your own cloud files.
// Keys stay on this device and are only sent to the provider itself.
import * as N from './native.js';
import { setting } from './store.js';

export const PROVIDERS = { rd: 'Real-Debrid', ad: 'AllDebrid' };
const KEY = 'debrid-accounts';
export function accounts() {
  try {
    const value = JSON.parse(N.cacheRead(KEY) || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}
export function saveAccount(id, key) {
  const a = accounts();
  if (key) a[id] = { key }; else delete a[id];
  N.cacheWrite(KEY, JSON.stringify(a));
  if (id === 'ad') { N.cacheWrite('debrid-library', ''); if (typeof document !== 'undefined') document.dispatchEvent(new Event('debrid-account-changed')); }
}
export function preferredProvider() {
  const a = accounts(), id = setting('debridPreferred');
  return a[id]?.key ? id : Object.keys(PROVIDERS).find((p) => a[p]?.key) || '';
}
export async function api(id, path, method = 'GET', fields, overrideKey) {
  const key = overrideKey || accounts()[id]?.key;
  if (!key) throw new Error(`Connect ${PROVIDERS[id]} in Settings > Debrid.`);
  const headers = { Authorization: 'Bearer ' + key };
  let body = '';
  if (fields) { body = Object.entries(fields).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&'); headers['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const base = id === 'rd' ? 'https://api.real-debrid.com/rest/1.0/' : 'https://api.alldebrid.com/';
  let raw;
  try { raw = await N.call(method, base + path, headers, body); }
  catch { throw new Error(`${PROVIDERS[id]} request failed. Check your key, subscription and connection.`); }
  let r;
  try { r = raw ? JSON.parse(raw) : {}; } catch { throw new Error(`${PROVIDERS[id]} returned an invalid response.`); }
  if (r.error || r.status === 'error') {
    const code = String(id === 'rd' ? r.error_code ?? r.error : r.error?.code || '');
    if (id === 'rd' ? /^(8|bad_token)$/.test(code) : /^(AUTH_|API_KEY)/.test(code)) throw new Error(`${PROVIDERS[id]} key is invalid or expired. Reconnect it in Debrid settings.`);
    if (id === 'rd' && /^(10|11)$/.test(code)) throw new Error('Real-Debrid requires account verification. Complete it on the Real-Debrid website, then retry.');
    if (id === 'rd' && /^(9|14|15)$/.test(code)) throw new Error('Real-Debrid denied account access. Check your account status and subscription.');
    if (id === 'rd' ? /^20$/.test(code) : /PREMIUM|SUBSCRIPTION/.test(code)) throw new Error(`${PROVIDERS[id]} subscription is required or has expired.`);
    throw new Error(`${PROVIDERS[id]} could not complete this request. Try another source or check your subscription.`);
  }
  return id === 'ad' ? r.data || {} : r;
}
export async function validateAccount(id, key) {
  if (!PROVIDERS[id] || !key || /\s/.test(key)) throw new Error('Paste a valid API key.');
  const r = await api(id, id === 'rd' ? 'user' : 'v4/user', 'GET', null, key);
  if (id === 'rd' ? !r.username : !r.user?.username) throw new Error('The account could not be verified.');
  return true;
}
export function videoFiles(files) {
  return files.filter((f) => /\.(mkv|mp4|avi|mov|m4v|ts|webm)$/i.test(f.name || '') && !/(?:^|[\/._ -])sample(?:[\/._ -]|$)/i.test(f.name));
}
export function flattenFiles(files, prefix = '') {
  const out = [];
  for (const f of files || []) {
    const name = prefix + (f.n || '');
    if (Array.isArray(f.e)) out.push(...flattenFiles(f.e, name + '/'));
    else out.push({ name, size: +f.s || 0, link: f.l });
  }
  return out;
}
