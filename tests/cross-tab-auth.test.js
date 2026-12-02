// Several tabs of one browser (owner, 8 Nov 2026: four tabs open while registering). The session lives in localStorage, so when one tab signs in,
// switches account or signs out, every other tab has to follow without syncing account lists before carrying pending signup and guest data.
// app-core.js is one long file, so the function under test is cut out and run against a fake page.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const CORE = fs.readFileSync(path.join(__dirname, '..', 'app-core.js'), 'utf8');
const FN = CORE.slice(CORE.indexOf('function crossTabAuth('), CORE.indexOf('function readConfirmLink('));
const KEY = 'elan_auth_session';

function tab({ auth = null, cart = [{ sid: 's1', q: 2 }], favs = ['f1', 'f2'], cartOwner = '', favOwner = '', preview = false, loggingOut = false } = {}) {
  const log = { reloads: 0, menus: 0, adopted: [], cartSync: [], favSync: 0, steps: [], carryCalls: [], guestClaims: [] };
  const context = vm.createContext({
    AUTH: auth, CART: cart, FAVS: favs, CART_OWNER: cartOwner, FAV_OWNER: favOwner, CART_REV: 0, FAV_REV: 0, LOGGING_OUT: loggingOut, CART_FIRST_SYNC_DONE: false,
    location: { reload: () => { log.reloads++; } }, JSON, Promise,
    buildMenu: () => { log.menus++; log.steps.push('menu'); },
    adoptAccountLists: (id) => { log.adopted.push(id); log.steps.push('adopt'); },
    carryClaim: (token, user) => { log.carryCalls.push({ token, user }); log.steps.push('carry'); return Promise.resolve(false); },
    GuestIdentity: { claim: (token) => { log.guestClaims.push(token); log.steps.push('guest'); return Promise.resolve(false); } },
    syncCartFromCloud: (merge) => { log.cartSync.push(merge); log.steps.push('cart'); },
    syncFavsFromCloud: () => { log.favSync++; log.steps.push('favs'); }
  });
  context.window = context;
  if (preview) context.ELAN_EDITOR_PREVIEW = true;
  vm.runInContext('var AUTH_ID=function(){return AUTH&&AUTH.user&&AUTH.user.id||""};' + FN.replace(/authUserId\(\)/g, 'AUTH_ID()'), context, { filename: 'app-core.js (cross tab)' });
  const fire = (key, value) => vm.runInContext('crossTabAuth', context)({ key, newValue: value });
  return { fire, log, context };
}
const session = (id) => JSON.stringify({ access_token: 't-' + id, user: { id, created_at: '2026-12-02T08:00:00.000Z' } });
const turn = () => new Promise((resolve) => setImmediate(resolve));

test('another tab signed out: this tab drops the lists from memory, stops writing and reloads as a visitor', async () => {
  const t = tab({ auth: { access_token: 't', user: { id: 'u1' } }, cartOwner: 'u1', favOwner: 'u1' });
  await t.fire(KEY, null);
  assert.equal(t.context.AUTH, null);
  assert.equal(t.context.LOGGING_OUT, true, 'no cart or favourites write can happen between now and the reload');
  assert.deepEqual(Array.from(t.context.CART), []);
  assert.deepEqual(Array.from(t.context.FAVS), []);
  assert.equal(t.log.reloads, 1);
  assert.deepEqual(t.log.steps, [], 'logout does not claim or sync account lists');
});

test('another tab signed in while this one was a visitor: carry and guest claims finish before account list sync', async () => {
  const t = tab({ auth: null });
  await t.fire(KEY, session('u1'));
  assert.equal(t.context.AUTH.user.id, 'u1');
  assert.deepEqual(t.log.adopted, ['u1']);
  assert.deepEqual(t.log.cartSync, [true], 'first sync of this tab merges what the visitor had');
  assert.equal(t.log.favSync, 1);
  assert.equal(t.log.reloads, 0);
  assert.equal(t.log.menus, 1);
  assert.deepEqual(t.log.steps, ['adopt', 'menu', 'carry', 'guest', 'cart', 'favs']);
  assert.deepEqual(t.log.carryCalls.map(({ token, user }) => [token, user.id]), [['t-u1', 'u1']]);
  assert.deepEqual(t.log.guestClaims, ['t-u1']);
  assert.equal(t.context.CART.length, 1, 'nothing is thrown away here; adoptAccountLists decides about another owner\'s lists');
});

test('account list sync waits for a delayed signup carry and then a delayed guest identity claim', async () => {
  const t = tab({ auth: null });
  let finishCarry, finishGuest;
  t.context.carryClaim = (token, user) => {
    t.log.carryCalls.push({ token, user }); t.log.steps.push('carry');
    return new Promise((resolve) => { finishCarry = resolve; });
  };
  t.context.GuestIdentity.claim = (token) => {
    t.log.guestClaims.push(token); t.log.steps.push('guest');
    return new Promise((resolve) => { finishGuest = resolve; });
  };
  const pending = t.fire(KEY, session('u2'));
  assert.deepEqual(t.log.steps, ['adopt', 'menu', 'carry'], 'the menu updates immediately while the bounded carry is pending');
  assert.deepEqual(t.log.cartSync, []);
  finishCarry(false);
  await turn();
  assert.deepEqual(t.log.steps, ['adopt', 'menu', 'carry', 'guest']);
  assert.deepEqual(t.log.cartSync, [], 'the guest claim must also finish first');
  finishGuest(false);
  await pending;
  assert.deepEqual(t.log.steps, ['adopt', 'menu', 'carry', 'guest', 'cart', 'favs']);
});

test('another tab switched to a different account: the lists are adopted for the new account (the old account\'s are dropped by adoptAccountLists)', async () => {
  const t = tab({ auth: { access_token: 't', user: { id: 'u1' } }, cartOwner: 'u1', favOwner: 'u1' });
  await t.fire(KEY, session('u2'));
  assert.deepEqual(t.log.adopted, ['u2']);
  assert.equal(t.log.reloads, 0);
  assert.deepEqual(t.log.steps, ['adopt', 'menu', 'carry', 'guest', 'cart', 'favs']);
});

test('a refreshed token of the same account only updates the session: no reload and no sync', async () => {
  const t = tab({ auth: { access_token: 'old', user: { id: 'u1' } } });
  await t.fire(KEY, session('u1'));
  assert.equal(t.context.AUTH.access_token, 't-u1');
  assert.deepEqual(t.log.adopted, []);
  assert.deepEqual(t.log.cartSync, []);
  assert.equal(t.log.reloads, 0);
  assert.equal(t.log.menus, 1);
  assert.deepEqual(t.log.steps, ['menu']);
});

test('other keys, the editor preview, a tab that is itself signing out, and a broken value are all safe', async () => {
  const other = tab({ auth: { user: { id: 'u1' } } });
  await other.fire('elan_cart', '[]');
  assert.equal(other.log.menus, 0);
  assert.equal(other.context.AUTH.user.id, 'u1');
  const preview = tab({ auth: { user: { id: 'u1' } }, preview: true });
  await preview.fire(KEY, null);
  assert.equal(preview.context.AUTH.user.id, 'u1', 'the editor preview never follows the session');
  const busy = tab({ auth: { user: { id: 'u1' } }, loggingOut: true });
  await busy.fire(KEY, null);
  assert.equal(busy.log.reloads, 0, 'the tab that is signing out reloads by itself, once');
  const broken = tab({ auth: { user: { id: 'u1' } } });
  await broken.fire(KEY, '{not json');
  assert.equal(broken.context.AUTH, null, 'an unreadable session counts as signed out');
  assert.equal(broken.log.reloads, 1);
});

test('the page listens for the session key with this function', () => {
  assert.match(CORE, /window\.addEventListener\('storage',crossTabAuth\);/);
});
