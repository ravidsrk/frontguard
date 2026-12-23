/**
 * Lantern St. Records, a made-up shop with one deliberate bug.
 *
 * `shopServer('before')` is the shop as it was approved. `shopServer('after')` has one change:
 * a colour token was renamed and shop.css still uses the old name. It also has a new page.
 */
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (file) => readFileSync(join(here, file));

const records = [
  ['s-harbour', 'Harbour Lights', 'The Slow Ferries', '$24.00'],
  ['s-bus', 'Night Bus Home', 'Odile Marsh', '$21.00'],
  ['s-copper', 'Copper Wire', 'Tomas Vane Trio', '$26.00'],
  ['s-weather', 'Small Weather', 'Ines and the Kites', '$22.00'],
  ['s-engines', 'Paper Engines', 'Hollis Ray', '$19.00'],
  ['s-lights', 'Left at the Lights', 'Marrow Street', '$23.00'],
];

const sleeve = (id) => `<svg class="sleeve" role="img" aria-label="Record sleeve"><use href="#${id}"/></svg>`;

/** Changes on every request, like a live feed would. The sample config masks it. */
const spinning = () => records[Math.floor(Date.now() / 1000) % records.length][1];

const page = (title, body) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<link rel="stylesheet" href="/tokens.css">
<link rel="stylesheet" href="/shop.css">
</head>
<body>
${read('sleeves.svg.html')}
<header class="top"><div class="wrap">
  <a class="logo" href="/">Lantern St. Records</a>
  <nav><a href="/">New in</a><a href="/gift-cards">Gift cards</a><a href="/delivery">Delivery</a></nav>
  <a class="crate" href="/checkout">Crate (3)</a>
</div></header>
<main><div class="wrap">${body}</div></main>
<footer><div class="wrap">Lantern St. Records, 14 Lantern Street. Open until seven, six days a week.</div></footer>
</body>
</html>`;

const home = () => page('Lantern St. Records', `
<p class="now">Now spinning in the shop: ${spinning()}, side ${Date.now() % 2 ? 'A' : 'B'}</p>
<h1>New in this week</h1>
<p class="lead">Six records we can't stop playing.</p>
<ul class="grid">${records.map(([id, title, artist, price]) => `
  <li class="record">${sleeve(id)}<h3>${title}</h3><p>${artist}</p><p class="price">${price}</p></li>`).join('')}
</ul>`);

const checkout = () => page('Checkout', `
<h1>Your order</h1>
<div class="cols">
<div>
  <section class="card"><h2>3 records</h2>
    <ul class="items">${records.slice(0, 3).map(([id, title, artist, price]) => `
      <li>${sleeve(id)}<div><h3>${title}</h3><p>${artist}</p></div><span class="price">${price}</span></li>`).join('')}
    </ul>
  </section>
  <section class="card ship"><div><h2>Deliver to</h2><p>Robin Okafor, 8 Quay Road, Flat 2</p></div><a href="/delivery">Change</a></section>
</div>
<aside class="card"><h2>Summary</h2>
  <dl class="sum">
    <div><dt>3 records</dt><dd>$71.00</dd></div>
    <div><dt>Delivery</dt><dd>$6.00</dd></div>
    <div class="total"><dt>Total</dt><dd>$77.00</dd></div>
  </dl>
  <button class="pay" type="submit">Pay $77.00</button>
  <p class="note">You can return any record within 30 days.</p>
</aside>
</div>`);

const delivery = () => page('Delivery', `
<h1>Delivery</h1>
<p class="lead">Every record ships in a stiff mailer.</p>
<div class="rows">
  <section class="card"><h2>Standard</h2><p>Three to five days</p><strong>$6.00</strong></section>
  <section class="card"><h2>Express</h2><p>Next working day</p><strong>$14.00</strong></section>
  <section class="card"><h2>Pick up in the shop</h2><p>Ready in an hour</p><strong>Free</strong></section>
</div>`);

const giftCards = () => page('Gift cards', `
<h1>Gift cards</h1>
<p class="lead">For the friend who already owns everything.</p>
<div class="gifts">
  <div class="gift" style="background:#16324f"><span>One record</span><b>$25</b></div>
  <div class="gift" style="background:#c85a2e"><span>Two records</span><b>$50</b></div>
  <div class="gift" style="background:#1d6b57"><span>A full crate</span><b>$100</b></div>
</div>`);

const files = {
  '/shop.css': ['shop.css', 'text/css'],
  '/bricolage.woff2': ['bricolage.woff2', 'font/woff2'],
};

/** @param {'before' | 'after'} version */
export function shopServer(version) {
  const pages = { '/': home, '/checkout': checkout, '/delivery': delivery };
  if (version === 'after') pages['/gift-cards'] = giftCards;

  return createServer((request, response) => {
    const path = new URL(request.url, 'http://shop').pathname;
    const [file, type] = path === '/tokens.css' ? [`tokens.${version}.css`, 'text/css'] : files[path] ?? [];
    if (file) {
      response.writeHead(200, { 'content-type': type });
      response.end(read(file));
      return;
    }
    const html = pages[path]?.();
    response.writeHead(html ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    response.end(html ?? page('Not found', '<h1>Not found</h1>'));
  });
}
