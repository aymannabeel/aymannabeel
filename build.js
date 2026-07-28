/* Inline style.css and the js/ files into one self-contained HTML file.
   node build.js            -> factory-forge.html (full document, open anywhere)
   node build.js --fragment -> prints a <head>/<body>-less fragment on stdout   */

const fs = require('fs');
const path = require('path');

const read = f => fs.readFileSync(path.join(__dirname, f), 'utf8');

const SCRIPTS = ['js/data.js', 'js/core.js', 'js/render.js', 'js/ui.js', 'js/main.js'];

let html = read('index.html');

// Replacements go through a function: the sources contain "$'" (from "'$' +
// money") and other $-patterns that String.replace would otherwise expand.
html = html.replace(
  '<link rel="stylesheet" href="style.css">',
  () => '<style>\n' + read('style.css') + '</style>',
);

for (const src of SCRIPTS) {
  html = html.replace(
    `<script src="${src}"></script>`,
    () => `<script>\n/* ── ${src} ── */\n${read(src)}</script>`,
  );
}

if (process.argv.includes('--fragment')) {
  // The Artifact host supplies <!doctype>, <head> and <body>; keep only what
  // belongs inside them (the <title> is lifted back out by the host).
  const title = html.match(/<title>.*?<\/title>/s)[0];
  const style = html.match(/<style>.*?<\/style>/s)[0];
  const body  = html.match(/<body>(.*?)<\/body>/s)[1];
  process.stdout.write(`${title}\n${style}\n${body.trim()}\n`);
} else {
  fs.writeFileSync(path.join(__dirname, 'factory-forge.html'), html);
  const kb = (Buffer.byteLength(html) / 1024).toFixed(1);
  console.log(`factory-forge.html written (${kb} KB, no dependencies)`);
}
