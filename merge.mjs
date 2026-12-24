// Adds problems from other folders to one: node merge.mjs <target folder> <source folder>...
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';

const [target, ...sources] = process.argv.slice(2);
if (!sources.length) {
  console.error('usage: node merge.mjs <target folder> <source folder>...');
  process.exit(2);
}
const read = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : []);
for (const source of sources) {
  const fresh = read(`${source}/index.json`);
  for (const { id } of fresh) copyFileSync(`${source}/${id}.json`, `${target}/${id}.json`);
  for (const list of ['index.json', 'report.json']) {
    const byId = new Map([...read(`${target}/${list}`), ...read(`${source}/${list}`)].map((x) => [x.id, x]));
    writeFileSync(`${target}/${list}`, JSON.stringify([...byId.values()]));
  }
  console.log(`${source}: ${fresh.length} problems`);
}
console.log(`${target}: ${read(`${target}/index.json`).length} problems in total`);
