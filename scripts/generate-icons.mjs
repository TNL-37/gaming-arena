import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, '..', 'public');
const svgContent = fs.readFileSync(path.join(publicDir, 'logo.svg'), 'utf8');

function buildIco(entries) {
  const headerSize = 6 + entries.length * 16;
  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);

  let offset = headerSize;
  entries.forEach((entry, idx) => {
    const pos = 6 + idx * 16;
    const dim = entry.size >= 256 ? 0 : entry.size;
    header.writeUInt8(dim, pos + 0);
    header.writeUInt8(dim, pos + 1);
    header.writeUInt8(0, pos + 2);
    header.writeUInt8(0, pos + 3);
    header.writeUInt16LE(1, pos + 4);
    header.writeUInt16LE(32, pos + 6);
    header.writeUInt32LE(entry.png.length, pos + 8);
    header.writeUInt32LE(offset, pos + 12);
    offset += entry.png.length;
  });

  return Buffer.concat([header, ...entries.map((e) => e.png)]);
}

async function renderPng(page, size, { background = 'transparent', scale = 1 } = {}) {
  const inner = Math.round(size * scale);
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<!doctype html>
<html>
  <head>
    <style>
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body {
        width: ${size}px;
        height: ${size}px;
        overflow: hidden;
        background: ${background};
        display: flex;
        align-items: center;
        justify-content: center;
      }
      svg {
        width: ${inner}px;
        height: ${inner}px;
        display: block;
        shape-rendering: crispEdges;
      }
    </style>
  </head>
  <body>${svgContent}</body>
</html>`);
  return page.screenshot({
    type: 'png',
    omitBackground: background === 'transparent',
  });
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });

  const png16 = await renderPng(page, 16);
  const png32 = await renderPng(page, 32);
  const apple = await renderPng(page, 180, { background: '#0b1021', scale: 0.86 });
  const icon192 = await renderPng(page, 192);
  const icon512 = await renderPng(page, 512);
  const maskable512 = await renderPng(page, 512, { background: '#0b1021', scale: 0.76 });

  fs.writeFileSync(path.join(publicDir, 'favicon.ico'), buildIco([
    { size: 16, png: png16 },
    { size: 32, png: png32 },
  ]));
  fs.writeFileSync(path.join(publicDir, 'apple-touch-icon.png'), apple);
  fs.writeFileSync(path.join(publicDir, 'icon-192.png'), icon192);
  fs.writeFileSync(path.join(publicDir, 'icon-512.png'), icon512);
  fs.writeFileSync(path.join(publicDir, 'icon-maskable-512.png'), maskable512);

  process.stdout.write('Generated logo.svg icons cleanly in public/.\n');
} finally {
  await browser.close();
}