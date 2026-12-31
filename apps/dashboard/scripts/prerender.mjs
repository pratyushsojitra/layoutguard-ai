import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dashboardDir = resolve(import.meta.dirname, '..');
const ssrDir = resolve(dashboardDir, '.ssr-tmp');
const distHtmlPath = resolve(dashboardDir, 'dist', 'index.html');
const ssrEntryUrl = pathToFileURL(resolve(ssrDir, 'prerender.js')).href;

const mod = await import(ssrEntryUrl);
const appHtml = mod.renderLandingHtml();
const html = readFileSync(distHtmlPath, 'utf8');

if (!html.includes('<!--app-html-->')) {
  throw new Error('Prerender placeholder <!--app-html--> not found in dist/index.html');
}

const prerendered = html.replace('<!--app-html-->', appHtml);
writeFileSync(distHtmlPath, prerendered, 'utf8');
rmSync(ssrDir, { recursive: true, force: true });
console.log(`[prerender] Injected ${appHtml.length} chars of static landing HTML into dist/index.html.`);
