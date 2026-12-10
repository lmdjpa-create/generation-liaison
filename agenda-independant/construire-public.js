'use strict';

const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const root = __dirname;
const output = path.join(root, '..', 'docs');
const local = fs.readFileSync(path.join(root, 'consultation.html'), 'utf8');
let page = fs.readFileSync(path.join(root, 'public.html'), 'utf8');

function extract(pattern, label) {
  const match = local.match(pattern);
  if (!match) throw new Error(`Impossible de trouver ${label} dans la consultation locale.`);
  return match[1];
}

function insert(marker, value) {
  if (page.split(marker).length !== 2) throw new Error(`Emplacement invalide : ${marker}`);
  page = page.replace(marker, () => value);
}

insert('<!-- DEPARTMENTS -->', extract(/<select id="commune-finder-department"[^>]*>([\s\S]*?)<\/select>/u, 'les départements'));
insert('<!-- SOURCES -->', extract(/<select id="collectivite-source"[^>]*>([\s\S]*?)<\/select>/u, 'les collectivités'));
insert('<!-- AGENDA GROUPS -->', extract(/(      <div class="agenda-links-group">[\s\S]*?)(?=      <p>Ces sites peuvent)/u, 'les groupes de liens'));

fs.mkdirSync(output, { recursive: true });
fs.writeFileSync(path.join(output, 'index.html'), page);
fs.copyFileSync(path.join(root, 'consultation.css'), path.join(output, 'consultation.css'));
esbuild.buildSync({
  entryPoints: [path.join(root, 'public.js')],
  outfile: path.join(output, 'public.js'),
  bundle: true,
  platform: 'browser',
  target: 'es2022',
  charset: 'utf8'
});
