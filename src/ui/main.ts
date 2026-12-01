/** Entry point of the vault page. Refuses to run without a secure random number generator. */
import { NoSecureRandomError, requireCrypto } from '../lib/entropy.js';
import { t } from '../strings/en.js';
import { VaultApp } from './app.js';
import { h } from './dom.js';

function boot(): void {
  const root = document.getElementById('app');
  if (!root) return;
  // Never run inside someone else's frame (a framing page could cover or rearrange the steps).
  if (window.top !== window.self) {
    root.replaceChildren(h('main', { class: 'card', id: 'framed' }, h('h1', {}, t('app.framed'))));
    return;
  }
  try {
    requireCrypto();
  } catch (e) {
    if (!(e instanceof NoSecureRandomError)) throw e;
    root.replaceChildren(h('main', { class: 'card', id: 'no-crypto' }, h('h1', {}, t('app.noCrypto.title')), h('p', {}, t('app.noCrypto.body'))));
    return;
  }
  const app = new VaultApp({ root });
  app.start();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
