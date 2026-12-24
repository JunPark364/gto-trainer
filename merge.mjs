// Adds problems from other folders to one, and settles them (see below): node merge.mjs <target folder> <source folder>...
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

/**
 * The solver spends little time on places it almost never gets to, such as after a move GTO does
 * not make. There it can still mix in options whose own EV shows they lose a lot. Those are taken
 * out, so that the frequencies on screen never disagree with the EVs next to them.
 */
function settle(node) {
  if (node.t === 'end') return 0;
  if (node.t !== 'hero') return settle(node.next);
  let changed = node.options.reduce((a, o) => a + settle(o.next), 0);
  const best = Math.max(...node.options.map((o) => o.ev));
  const limit = (node.street === 0 ? 0.05 : 0.02) * node.pot;
  const good = node.options.filter((o) => best - o.ev <= limit);
  const wrong = node.options.filter((o) => best - o.ev > limit && o.f >= 0.01);
  if (wrong.length) {
    const sum = good.reduce((a, o) => a + o.f, 0);
    for (const o of good) o.f = sum > 0 ? Math.round((o.f / sum) * 1000) / 1000 : o.ev === best ? 1 : 0;
    for (const o of node.options) if (!good.includes(o)) o.f = 0;
    changed += 1;
  }
  return changed;
}

const [target, ...sources] = process.argv.slice(2);
if (!sources.length) {
  console.error('usage: node merge.mjs <target folder> <source folder>...');
  process.exit(2);
}
const read = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : []);
for (const source of sources) {
  const fresh = read(`${source}/index.json`);
  let settled = 0;
  for (const { id } of fresh) {
    const problem = read(`${source}/${id}.json`);
    settled += settle(problem.tree);
    writeFileSync(`${target}/${id}.json`, JSON.stringify(problem));
  }
  for (const list of ['index.json', 'report.json']) {
    const byId = new Map([...read(`${target}/${list}`), ...read(`${source}/${list}`)].map((x) => [x.id, x]));
    writeFileSync(`${target}/${list}`, JSON.stringify([...byId.values()]));
  }
  console.log(`${source}: ${fresh.length} problems, ${settled} decisions settled`);
}
console.log(`${target}: ${read(`${target}/index.json`).length} problems in total`);
