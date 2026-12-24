// Packs the app and all its problems into one HTML file: node bundle.mjs <output.html> [data folder]
import { readFileSync, writeFileSync } from 'node:fs';

const [out, data = 'web/data'] = process.argv.slice(2);
if (!out) {
  console.error('usage: node bundle.mjs <output.html> [data folder]');
  process.exit(2);
}
const read = (path) => readFileSync(path, 'utf8');
const index = JSON.parse(read(`${data}/index.json`));
const problems = Object.fromEntries(index.map(({ id }) => [id, JSON.parse(read(`${data}/${id}.json`))]));
const script = [
  `window.GTO_PROBLEMS = ${JSON.stringify({ index, problems })};`,
  ...['hand', 'why', 'player', 'store', 'app'].map((name) => read(`web/${name}.js`).replaceAll(/^(import .*\n|export )/gm, '')),
].join('\n').replaceAll('</', '<\\/');
const html = read('web/index.html')
  .replace('<link rel="stylesheet" href="style.css">', () => `<style>\n${read('web/style.css')}</style>`)
  .replace('<script type="module" src="app.js"></script>', () => `<script type="module">\n${script}\n</script>`);
writeFileSync(out, html);
console.log(`${out}: ${index.length} problems, ${Math.round(html.length / 1024)} KB`);
