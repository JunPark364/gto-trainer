// Serves the app and keeps every player's hands. There is no password: whoever knows an id can
// open its records, so nothing private belongs here.

import { DurableObject } from 'cloudflare:workers';
import { cleanHand, cleanName } from '../web/player.js';

const MAX_HANDS = 20000;
const MAX_BODY = 200_000;

/** One player: a small database of its own. */
export class Player extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
  }

  /** Only a player that was created has a table, so looking up an unknown id stores nothing. */
  exists() {
    return this.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'hands'").toArray().length > 0;
  }

  create() {
    this.sql.exec('CREATE TABLE IF NOT EXISTS hands (key TEXT PRIMARY KEY, at INTEGER NOT NULL, data TEXT NOT NULL)');
  }

  hands() {
    if (!this.exists()) return null;
    return this.sql.exec('SELECT data FROM hands ORDER BY at DESC LIMIT 2000').toArray().map((row) => JSON.parse(row.data));
  }

  /** Sending the same hand twice is harmless. */
  add(hands) {
    if (!this.exists()) return 'unknown';
    const { n } = this.sql.exec('SELECT COUNT(*) AS n FROM hands').one();
    if (n + hands.length > MAX_HANDS) return 'full';
    for (const hand of hands) {
      this.sql.exec('INSERT OR IGNORE INTO hands VALUES (?, ?, ?)', hand.key, hand.at, JSON.stringify(hand));
    }
    return 'ok';
  }
}

const json = (value, status = 200) => Response.json(value, { status, headers: { 'cache-control': 'no-store' } });
const fail = (status, error) => json({ error }, status);

async function api(request, env, url) {
  const match = url.pathname.match(/^\/api\/players\/([^/]+)(\/hands)?$/);
  if (!match) return fail(404, 'not found');
  let name;
  try {
    name = cleanName(decodeURIComponent(match[1]));
  } catch { /* badly encoded */ }
  if (!name) return fail(400, 'bad id');
  const player = env.PLAYERS.get(env.PLAYERS.idFromName(name));
  const route = `${request.method} ${match[2] ?? ''}`;

  if (route === 'GET ') {
    const hands = await player.hands();
    return hands ? json({ name, hands }) : fail(404, 'unknown id');
  }
  if (route === 'PUT ') {
    await player.create();
    return json({ name });
  }
  if (route === 'POST /hands') {
    const text = await request.text();
    if (text.length > MAX_BODY) return fail(413, 'too much at once');
    let hands;
    try {
      hands = JSON.parse(text).map(cleanHand);
    } catch {
      return fail(400, 'bad hands');
    }
    if (hands.length > 100 || hands.includes(null)) return fail(400, 'bad hands');
    const result = await player.add(hands);
    return result === 'ok' ? json({ saved: hands.length }) : result === 'full' ? fail(409, 'full') : fail(404, 'unknown id');
  }
  return fail(405, 'not allowed');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    return url.pathname.startsWith('/api/') ? api(request, env, url) : env.ASSETS.fetch(request);
  },
};
