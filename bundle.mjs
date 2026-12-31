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

/** Each module becomes a function of its own, so that two can use the same name inside. */
function pack(name) {
  const text = read(`web/${name}.js`);
  const names = [...text.matchAll(/^export (?:const|function|class) (\w+)/gm)].map((m) => m[1]);
  const body = text
    .replaceAll(/^import (\{.*\}) from '\.\/(\w+)\.js';$/gm, 'const $1 = modules.$2;')
    .replaceAll(/^export /gm, '');
  return `modules.${name} = (() => {\n${body}\nreturn { ${names.join(', ')} };\n})();`;
}

const script = [
  `window.GTO_PROBLEMS = ${JSON.stringify({ index, problems })};`,
  'const modules = {};',
  ...['hand', 'why', 'player', 'store', 'ui', 'deck', 'table', 'bots', 'tournament', 'free', 'rules', 'home', 'app'].map(pack),
].join('\n').replaceAll('</', '<\\/');
const html = read('web/index.html')
  .replace('<link rel="stylesheet" href="style.css">', () => `<style>\n${read('web/style.css')}</style>`)
  .replace('<script type="module" src="app.js"></script>', () => `<script type="module">\n${script}\n</script>`);
writeFileSync(out, html);
console.log(`${out}: ${index.length} problems, ${Math.round(html.length / 1024)} KB`);
