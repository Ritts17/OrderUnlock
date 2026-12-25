// Angel One SmartAPI authentication: password + TOTP login, device headers,
// and an on-disk session cache. Mirrors the handshake used by the Falcon repo
// (POST loginByPassword with clientcode/password/totp → jwtToken/refreshToken/feedToken).
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';

export const BASE = 'https://apiconnect.angelone.in';
const LOGIN = '/rest/auth/angelbroking/user/v1/loginByPassword';
const PROFILE = '/rest/secure/angelbroking/user/v1/getProfile';
// Angel JWTs are valid for roughly one trading day.
const SESSION_TTL = 23 * 60 * 60 * 1000;

// ---------- TOTP (RFC 6238, SHA-1, 30 s step, 6 digits) ---------------------
function base32Decode(s) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = String(s).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, value = 0;
  const out = [];
  for (const ch of clean) {
    value = (value << 5) | alphabet.indexOf(ch);
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return Buffer.from(out);
}
export function totp(secret, now = Date.now()) {
  const key = base32Decode(secret);
  const counter = Math.floor(now / 30000);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', key).update(buf).digest();
  const off = hmac[hmac.length - 1] & 0x0f;
  const code = (hmac.readUInt32BE(off) & 0x7fffffff) % 1_000_000;
  return String(code).padStart(6, '0');
}

// ---------- device headers ---------------------------------------------------
function localIp() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) return a.address;
  }
  return '127.0.0.1';
}
function macAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (!a.internal && a.mac && a.mac !== '00:00:00:00:00:00') return a.mac.toUpperCase();
  }
  return '00:00:00:00:00:00';
}
let publicIpCache = null;
async function publicIp() {
  if (publicIpCache) return publicIpCache;
  try {
    const r = await fetch('https://api.ipify.org', { signal: AbortSignal.timeout(3000) });
    if (r.ok) publicIpCache = (await r.text()).trim() || '127.0.0.1';
  } catch {}
  return (publicIpCache ||= '127.0.0.1');
}

export class AngelSession {
  constructor({ apiKey, clientCode, password, totpSecret, sessionFile }) {
    this.apiKey = apiKey || '';
    this.clientCode = clientCode || '';
    this.password = password || '';
    this.totpSecret = totpSecret || '';
    this.sessionFile = sessionFile;
    this.jwt = null; this.refreshToken = null; this.feedToken = null;
    this.expires = 0; this.user = null;
    this.localIp = localIp(); this.mac = macAddress(); this.publicIp = '127.0.0.1';
    this._load();
  }

  get configured() { return Boolean(this.apiKey && this.clientCode && this.password && this.totpSecret); }
  get valid() { return Boolean(this.jwt && this.expires > Date.now()); }

  _load() {
    try {
      const t = JSON.parse(fs.readFileSync(this.sessionFile, 'utf8'));
      if (t && t.jwt && t.expires > Date.now()) {
        this.jwt = t.jwt; this.refreshToken = t.refreshToken; this.feedToken = t.feedToken;
        this.expires = t.expires; this.user = t.user || null;
      }
    } catch {}
  }
  _save() {
    try {
      fs.writeFileSync(this.sessionFile, JSON.stringify({
        jwt: this.jwt, refreshToken: this.refreshToken, feedToken: this.feedToken,
        expires: this.expires, user: this.user,
      }), { mode: 0o600 });
    } catch {}
  }
  clear() {
    this.jwt = null; this.refreshToken = null; this.feedToken = null; this.expires = 0; this.user = null;
    try { fs.unlinkSync(this.sessionFile); } catch {}
  }

  headers(extra = {}) {
    const h = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-UserType': 'USER',
      'X-SourceID': 'WEB',
      'X-ClientLocalIP': this.localIp,
      'X-ClientPublicIP': this.publicIp,
      'X-MACAddress': this.mac,
      'X-PrivateKey': this.apiKey,
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      ...extra,
    };
    if (this.jwt) h.Authorization = `Bearer ${this.jwt}`;
    return h;
  }

  // Basic POST wrapper with SmartAPI error handling. Throws {status} on failure.
  async post(path, body, { auth = true } = {}) {
    const res = await fetch(BASE + path, {
      method: 'POST',
      headers: this.headers(auth ? {} : { Authorization: '' }),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    let j = {};
    try { j = await res.json(); } catch {}
    if (res.status === 401 || res.status === 403) {
      const e = new Error(j.message || `HTTP ${res.status}`); e.status = 401; throw e;
    }
    if (!res.ok || j.status === false) {
      const e = new Error(j.message || `HTTP ${res.status}`); e.status = res.status; throw e;
    }
    return j;
  }

  async login() {
    if (!this.configured) throw new Error('Angel One credentials missing (ANGEL_API_KEY, ANGEL_CLIENT_CODE, ANGEL_PASSWORD, ANGEL_TOTP_SECRET)');
    this.publicIp = await publicIp();
    const j = await this.post(LOGIN, {
      clientcode: this.clientCode,
      password: this.password,
      totp: totp(this.totpSecret),
    }, { auth: false });
    const d = j.data || {};
    this.jwt = d.jwtToken || null;
    this.refreshToken = d.refreshToken || null;
    this.feedToken = d.feedToken || null;
    this.expires = Date.now() + SESSION_TTL;
    this.user = this.clientCode;
    try {
      const p = await this.post(PROFILE, { refreshToken: this.refreshToken });
      if (p.data) this.user = p.data.name || p.data.clientcode || this.clientCode;
    } catch {}
    this._save();
    return this;
  }

  // Several parts of the app may ask at once; they share one login.
  async ensure() {
    if (this.valid) return this;
    return (this._login ??= this.login().finally(() => { this._login = null; }));
  }
}
