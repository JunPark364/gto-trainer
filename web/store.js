// Keeps the player's id and hands on this device, and in step with the server when there is one.

import { cleanHand } from './player.js';

const NAME = 'gto-trainer-player';
const HANDS = 'gto-trainer-hands';
const LIMIT = 2000;

function read(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
}

function write(key, value) {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch { /* storage is off: keep it for this visit only */ }
}

export class Store {
  /** `online` is false in the single-file build, which has no server and no id. */
  constructor(online) {
    this.online = online;
    this.name = online ? read(NAME) : null;
    this.load();
  }

  get slot() {
    return this.name ? `${HANDS}:${this.name}` : HANDS;
  }

  load() {
    // Newest first. `pending` marks a hand the server doesn't have yet.
    this.hands = (read(this.slot) ?? []).filter((x) => cleanHand(x));
  }

  save() {
    this.hands.sort((a, b) => b.at - a.at);
    // Never drop a hand the server hasn't got.
    this.hands = this.hands.filter((x, i) => i < LIMIT || x.pending);
    write(this.slot, this.hands);
  }

  /** Resolves to the response, or throws when the server can't be reached or fails. */
  async call(name, path = '', options = {}) {
    const res = await fetch(`/api/players/${encodeURIComponent(name)}${path}`, options);
    if (!res.ok && res.status !== 404) throw new Error(`server: ${res.status}`);
    return res;
  }

  async exists(name) {
    return (await this.call(name)).ok;
  }

  async login(name, isNew) {
    if (isNew && !(await this.call(name, '', { method: 'PUT' })).ok) throw new Error('could not create the player');
    this.name = name;
    write(NAME, name);
    this.load();
    await this.sync();
  }

  logout() {
    this.name = null;
    write(NAME, null);
    this.hands = [];
  }

  add(hand) {
    const key = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12).padEnd(10, '0')}`;
    this.hands.unshift({ ...hand, key, at: Date.now(), ...(this.online && { pending: true }) });
    this.save();
    this.push().catch(() => { /* stays pending, sent with the next hand or visit */ });
  }

  /** Sends what the server lacks. */
  async push() {
    const { name } = this;
    if (!this.online || !name) return;
    const waiting = this.hands.filter((x) => x.pending);
    for (let i = 0; i < waiting.length; i += 100) {
      const batch = waiting.slice(i, i + 100);
      const body = JSON.stringify(batch.map(cleanHand));
      const res = await this.call(name, '/hands', { method: 'POST', body, headers: { 'content-type': 'application/json' } });
      if (!res.ok) throw new Error('the server does not know this player');
      batch.forEach((x) => { delete x.pending; });
    }
    if (waiting.length && this.name === name) this.save();
  }

  /** Sends what the server lacks and takes over what other devices have played. */
  async sync() {
    const { name } = this;
    if (!this.online || !name) return;
    await this.push();
    const res = await this.call(name);
    if (!res.ok || this.name !== name) return;
    const { hands } = await res.json();
    const known = new Set(hands.map((x) => x.key));
    this.hands = [...hands, ...this.hands.filter((x) => !known.has(x.key))];
    this.save();
  }
}
