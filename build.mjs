import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'fs';

const r = await build({
  entryPoints: ['src/main.jsx'], bundle: true, minify: true, write: false,
  format: 'iife', target: ['es2019'], jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
});
const js = r.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const css = readFileSync('src/style.css', 'utf8');

// Simple ship icon as inline SVG for the home-screen icon
const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 180"><rect width="180" height="180" fill="#0a0626"/><g stroke="#8c6eff" stroke-width="3" opacity=".7"><line x1="90" y1="20" x2="10" y2="180"/><line x1="90" y1="20" x2="50" y2="180"/><line x1="90" y1="20" x2="90" y2="180"/><line x1="90" y1="20" x2="130" y2="180"/><line x1="90" y1="20" x2="170" y2="180"/></g><path d="M90 70 L104 110 L140 128 L118 136 L100 124 L90 138 L80 124 L62 136 L40 128 L76 110Z" fill="#0b3b4a" stroke="#5ef2ff" stroke-width="4"/></svg>`;
const iconURI = 'data:image/svg+xml,' + encodeURIComponent(icon);

const manifest = {
  name: 'Beamline', short_name: 'Beamline', start_url: './', scope: './', display: 'fullscreen',
  orientation: 'portrait', background_color: '#05010f', theme_color: '#05010f',
  icons: [{ src: iconURI, sizes: '180x180', type: 'image/svg+xml' }],
};

const html = `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="utf-8">
<title>Beamline</title>
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="Beamline">
<meta name="theme-color" content="#05010f">
<link rel="apple-touch-icon" href="${iconURI}">
<link rel="manifest" href="manifest.webmanifest">
<style>${css}</style>
</head><body><div id="root"></div>
<script>document.addEventListener('gesturestart',e=>e.preventDefault());document.addEventListener('dblclick',e=>e.preventDefault());</script>
<script>${js}</script>
</body></html>`;

const sw = `const C='beamline-v1';
self.addEventListener('install',e=>{self.skipWaiting();e.waitUntil(caches.open(C).then(c=>c.addAll(['./','./index.html','./manifest.webmanifest']).catch(()=>{})));});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(n=>n!==C).map(n=>caches.delete(n)))).then(()=>self.clients.claim()));});
self.addEventListener('fetch',e=>{if(e.request.method!=='GET')return;e.respondWith(fetch(e.request).then(r=>{if(r&&r.ok&&new URL(e.request.url).origin===location.origin){const cl=r.clone();caches.open(C).then(c=>c.put(e.request,cl));}return r;}).catch(()=>caches.match(e.request).then(m=>m||(e.request.mode==='navigate'?caches.match('./index.html').then(x=>x||caches.match('./')):undefined))));});`;

mkdirSync('dist', { recursive: true });
writeFileSync('dist/index.html', html);
writeFileSync('dist/sw.js', sw);
writeFileSync('dist/manifest.webmanifest', JSON.stringify(manifest));
console.log('built', (html.length / 1024).toFixed(0) + 'KB');
