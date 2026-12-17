'use strict';

/* ---------- Helpers ---------- */
const $ = (s, r = document) => r.querySelector(s);
const db = window.supabase.createClient(
  window.COLLECHIVE_SUPABASE_URL,
  window.COLLECHIVE_SUPABASE_KEY
);
const CATS = [
  { id: 'pokemon', name: 'Pokémon', type: 'card' },
  { id: 'yugioh', name: 'Yu-Gi-Oh!', type: 'card' },
  { id: 'riftbound', name: 'Riftbound', type: 'card' },
  { id: 'hotwheels', name: 'Hot Wheels', type: 'car' },
  { id: 'matchbox', name: 'Matchbox', type: 'car' },
  { id: 'tomica', name: 'Tomica', type: 'car' },
];
const CONDITIONS = ['Mint', 'Near mint', 'Excellent', 'Good', 'Played', 'Damaged'];
const CURRENCIES = ['USD', 'PHP', 'EUR', 'GBP', 'JPY'];
const VIEWS = ['home', 'market', 'profile', 'new', 'detail', 'dash'];

const blank = () => ({ profile: 'My collector profile', currency: 'USD', cols: [], history: [], orders: [] });
const state = {
  user: null, data: blank(), cur: null, q: '', cat: 'all', sort: 'value',
  market: [], marketQ: '', marketCat: 'all', authReturnHash: '', handledCheckout: new Set(),
};
let flash = '';
let coverData = '';

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => crypto.randomUUID();
const pad = (n) => String(n).padStart(2, '0');
const money = (n) => {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: state.data.currency || 'USD' }).format(n);
  } catch {
    return String(n.toFixed(2));
  }
};
const dateStr = (t) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const allItems = () => state.data.cols.flatMap((c) => c.items);
const curCol = () => state.data.cols.find((c) => c.id === state.cur);
const go = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}

async function functionErrorMessage(error) {
  const response = error && error.context;
  if (response && typeof response.clone === 'function') {
    try {
      const body = await response.clone().json();
      if (typeof body?.error === 'string') return body.error;
    } catch {
      // Fall back to the Supabase Functions client message below.
    }
  }
  return error?.message || 'The server request failed.';
}

async function loadAccount(user) {
  let { data: profile, error } = await db
    .from('profiles')
    .select('display_name, currency, username, stripe_charges_enabled, stripe_details_submitted')
    .eq('user_id', user.id)
    .maybeSingle();
  if (error) throw error;

  if (!profile) {
    const displayName = String(user.user_metadata?.display_name || user.email || 'My collector profile').slice(0, 40);
    const result = await db
      .from('profiles')
      .insert({
        user_id: user.id,
        username: user.user_metadata?.username || null,
        display_name: displayName,
      })
      .select('display_name, currency, username, stripe_charges_enabled, stripe_details_submitted')
      .single();
    if (result.error) throw result.error;
    profile = result.data;
  }

  const [collectionsResult, itemsResult, historyResult] = await Promise.all([
    db.from('collections')
      .select('id, name, description, cover_data')
      .eq('user_id', user.id)
      .order('created_at', { ascending: true }),
    db.from('collection_items')
      .select('id, collection_id, name, category, item_condition, quantity, paid_each, worth_each, notes, added_at, for_sale, sale_price, sale_currency')
      .eq('user_id', user.id)
      .order('added_at', { ascending: true }),
    db.from('worth_history')
      .select('id, recorded_at, total_worth')
      .eq('user_id', user.id)
      .order('recorded_at', { ascending: false })
      .limit(200),
  ]);
  if (collectionsResult.error) throw collectionsResult.error;
  if (itemsResult.error) throw itemsResult.error;
  if (historyResult.error) throw historyResult.error;

  const itemsByCollection = new Map();
  for (const row of itemsResult.data) {
    const items = itemsByCollection.get(row.collection_id) || [];
    items.push({
      id: row.id,
      name: row.name,
      cat: row.category,
      cond: row.item_condition,
      qty: row.quantity,
      paid: Number(row.paid_each),
      value: Number(row.worth_each),
      notes: row.notes,
      added: Date.parse(row.added_at),
      forSale: row.for_sale,
      salePrice: row.sale_price === null ? null : Number(row.sale_price),
      saleCurrency: row.sale_currency,
    });
    itemsByCollection.set(row.collection_id, items);
  }

  state.user = {
    id: user.id,
    email: user.email,
    name: profile.display_name,
    username: profile.username,
    stripeChargesEnabled: profile.stripe_charges_enabled,
    stripeDetailsSubmitted: profile.stripe_details_submitted,
  };
  state.data = {
    profile: profile.display_name,
    currency: profile.currency,
    cols: collectionsResult.data.map((row) => ({
      id: row.id,
      name: row.name,
      desc: row.description,
      cover: row.cover_data,
      items: itemsByCollection.get(row.id) || [],
    })),
    history: historyResult.data.reverse().map((row) => ({
      id: row.id,
      t: Date.parse(row.recorded_at),
      v: Number(row.total_worth),
    })),
    orders: [],
  };
  const { data: orders, error: ordersError } = await db
    .from('marketplace_orders')
    .select('id, item_name, quantity, amount_total, currency, buyer_email, shipping_address, created_at')
    .eq('seller_id', user.id)
    .eq('status', 'paid')
    .order('created_at', { ascending: false })
    .limit(100);
  if (ordersError) throw ordersError;
  state.data.orders = orders;
}

async function signOut() {
  try {
    const { error } = await db.auth.signOut();
    if (error) {
      toast('Could not log out: ' + error.message);
      return;
    }
    state.user = null;
    state.data = blank();
    go('#/');
  } catch (error) {
    toast('Could not log out: ' + error.message);
  }
}

async function saveHistoryEntry(entry) {
  try {
    const { error } = await db.from('worth_history').insert({
      id: entry.id,
      user_id: state.user.id,
      recorded_at: new Date(entry.t).toISOString(),
      total_worth: entry.v,
    });
    if (error) {
      toast('Your change was saved, but its worth history could not be saved: ' + error.message);
      return false;
    }
    return true;
  } catch (error) {
    toast('Your change was saved, but its worth history could not be saved: ' + error.message);
    return false;
  }
}

function setAuthMode(mode) {
  const f = $('#authForm');
  const signup = mode === 'signup';
  f.dataset.mode = mode;
  $('#authTitle').textContent = signup ? 'Create your account' : 'Log in';
  $('#authSubmit').textContent = signup ? 'Create account' : 'Log in';
  $('#nameRow').hidden = !signup;
  f.elements['name'].disabled = !signup;
  f.elements['name'].required = signup;
  $('#usernameRow').hidden = !signup;
  f.elements['username'].disabled = !signup;
  f.elements['username'].required = signup;
  $('#loginIdentifierRow').hidden = signup;
  f.elements['loginIdentifier'].disabled = signup;
  f.elements['loginIdentifier'].required = !signup;
  $('#emailRow').hidden = !signup;
  f.elements['email'].disabled = !signup;
  f.elements['email'].required = signup;
  f.elements['password'].autocomplete = signup ? 'new-password' : 'current-password';
  $('#authSwitchText').textContent = signup ? 'Already have an account?' : 'New here?';
  $('#authSwitch').textContent = signup ? 'Log in' : 'Create an account';
  $('#authHelp').textContent = signup
    ? 'Email stays on your account, but you can log in without confirming it.'
    : 'Use your username to log in. Older accounts can still use their email.';
  $('#authErr').textContent = '';
}

function openAuth(mode, returnHash = '') {
  state.authReturnHash = returnHash;
  setAuthMode(mode);
  const d = $('#authDialog');
  if (!d.open) d.showModal();
}

$('#authSwitch').addEventListener('click', () =>
  setAuthMode($('#authForm').dataset.mode === 'login' ? 'signup' : 'login')
);

$('#authForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const fd = new FormData(f);
  const mode = f.dataset.mode;
  const username = String(fd.get('username') || '').trim().toLowerCase();
  const loginIdentifier = String(fd.get('loginIdentifier') || '').trim();
  const email = String(fd.get('email') || '').trim().toLowerCase();
  const pw = String(fd.get('password'));
  const name = String(fd.get('name') || '').trim();
  const fail = (m) => ($('#authErr').textContent = m);
  const submit = $('#authSubmit');
  if (submit.disabled) return;
  if (location.protocol === 'file:') {
    fail('This local file cannot sign in. Open the deployed site at https://collechive.onrender.com instead.');
    return;
  }
  submit.disabled = true;
  try {
    if (mode === 'signup') {
      if (!name) return fail('Enter your name.');
      if (!/^[a-z0-9_]{3,24}$/.test(username)) {
        return fail('Use a username with 3–24 letters, numbers, or underscores.');
      }
      const { data: available, error: availabilityError } = await db.rpc(
        'username_is_available',
        { p_username: username }
      );
      if (availabilityError) {
        return fail('Could not check username availability: ' + availabilityError.message);
      }
      if (!available) return fail('That username is already taken.');
      const { data, error } = await db.auth.signUp({
        email,
        password: pw,
        options: { data: { display_name: name.slice(0, 40), username } },
      });
      if (error) {
        const message = error.message || 'Could not create your account.';
        if (message.toLowerCase().includes('profiles_username_ci_unique')) {
          return fail('That username is already taken.');
        }
        if (message.toLowerCase().includes('email rate limit exceeded')) {
          return fail('Supabase is temporarily limiting confirmation emails. Wait before retrying; repeated attempts will not help. For ongoing signups, configure custom SMTP in Supabase.');
        }
        return fail(message);
      }
      if (!data.session) {
        return fail('Your account was created, but email confirmation is still enabled in Supabase.');
      }
      await loadAccount(data.user);
    } else {
      const { data, error } = await db.functions.invoke('login-with-username', {
        body: { username: loginIdentifier, password: pw },
      });
      if (error) {
        if (error.name === 'FunctionsHttpError' && typeof error.context?.json === 'function') {
          const response = await error.context.json();
          return fail(response.error || 'Invalid username or password.');
        }
        if (error.name === 'FunctionsFetchError') {
          return fail('Could not reach the login service. Open https://collechive.onrender.com and confirm the login function is deployed with the Render origin allowed.');
        }
        return fail(error.message);
      }
      if (!data?.session?.access_token || !data.session.refresh_token) {
        return fail('The login service returned an invalid session.');
      }
      const { data: session, error: sessionError } = await db.auth.setSession({
        access_token: data.session.access_token,
        refresh_token: data.session.refresh_token,
      });
      if (sessionError) return fail(sessionError.message);
      await loadAccount(session.user);
    }
    f.reset();
    $('#authDialog').close();
    const destination = state.authReturnHash || '#/profile';
    state.authReturnHash = '';
    go(destination);
    toast(mode === 'signup' ? 'Account created. Start your first collection.' : 'Welcome back, ' + state.user.name + '.');
  } catch (error) {
    fail(error.message || 'Could not load your account data. Please try again.');
  } finally {
    submit.disabled = false;
  }
});

/* ---------- Totals & history ---------- */
function totals() {
  let worth = 0, paid = 0, count = 0;
  for (const i of allItems()) {
    worth += i.value * i.qty;
    paid += i.paid * i.qty;
    count += i.qty;
  }
  return { worth, paid, gain: worth - paid, count };
}

function snapshot() {
  const v = totals().worth;
  const h = state.data.history;
  if (h.length && h[h.length - 1].v === v) return null;
  const entry = { id: uid(), t: Date.now(), v };
  h.push(entry);
  if (h.length > 200) h.shift();
  return entry;
}

/* ---------- Rendering ---------- */
function renderHeader(view) {
  const cur = (v) => (view === v ? ' aria-current="page"' : '');
  $('#nav').innerHTML = state.user
    ? `<a href="#/"${cur('home')}>Home</a><a href="#/market"${cur('market')}>Marketplace</a><a href="#/profile"${cur('profile')}>Collections</a><a href="#/dashboard"${cur('dash')}>Worth</a><span class="who">${esc(state.user.name)}</span><button class="navbtn solid" data-nav="logout" type="button">Log out</button>`
    : `<a href="#/"${cur('home')}>Home</a><a href="#/market"${cur('market')}>Marketplace</a><button class="navbtn" data-nav="signup" type="button">Sign up</button><button class="navbtn" data-nav="login" type="button">Log in</button>`;
  $('#ctaMain').textContent = state.user ? 'Open my collections' : 'Create free account';
  $('#ctaSecond').hidden = !!state.user;
}

function colCard(c) {
  const n = c.items.length;
  const worth = c.items.reduce((s, i) => s + i.value * i.qty, 0);
  const art = c.cover
    ? `<div class="art"><img src="${esc(c.cover)}" alt=""></div>`
    : `<div class="art"><strong>${esc(c.name)}</strong></div>`;
  return (
    `<a class="ccard" href="#/c/${esc(c.id)}">${art}<div class="cbody">` +
    `<div class="crow"><h3>${esc(c.name)}</h3><span class="count">${n} item${n === 1 ? '' : 's'}</span></div>` +
    `<p>${esc(c.desc || 'No description yet')}</p>${n ? `<p>Worth ${esc(money(worth))}</p>` : ''}</div></a>`
  );
}

function showProfile() {
  $('#pName').textContent = state.data.profile;
  $('#pUsername').textContent = state.user.username
    ? '@' + state.user.username
    : 'Username not set. This account can still log in with email.';
  $('#editUsername').textContent = state.user.username ? 'Change username' : 'Set username';
  $('#cCols').textContent = pad(state.data.cols.length);
  $('#cItems').textContent = pad(allItems().length);
  $('#pNote').textContent = flash || 'Organize your finds into collections.';
  flash = '';
  const empty = state.data.cols.length
    ? ''
    : '<div class="emptybox"><p>No collections yet. Start one, or load two sample collections to see how it works.</p>' +
      '<div class="row"><button class="ghost" data-act="sample" type="button">Load sample collections</button></div></div>';
  $('#cols').innerHTML =
    state.data.cols.map(colCard).join('') + empty +
    '<a class="ccard add" href="#/new"><b>+</b><strong>Start a new collection</strong><span>Give it a name, then add your items.</span></a>';
  $('#sellerStatus').textContent = state.user.stripeChargesEnabled
    ? 'Your Stripe account is ready. List items from a collection and receive sale payouts directly.'
    : state.user.stripeDetailsSubmitted
      ? 'Stripe is reviewing your account. You can finish setup or check back later.'
      : 'Connect a Stripe account to receive payouts for items you list.';
  $('#connectStripe').textContent = state.user.stripeDetailsSubmitted
    ? 'Continue Stripe setup'
    : 'Connect Stripe';
  $('#sellerOrders').innerHTML = state.data.orders.length
    ? state.data.orders.map((order) => {
      const address = order.shipping_address || {};
      const addressLines = [
        address.name,
        address.address && [
          address.address.line1,
          address.address.line2,
          [address.address.city, address.address.state, address.address.postal_code].filter(Boolean).join(' '),
          address.address.country,
        ].filter(Boolean).join('\n'),
        order.buyer_email,
      ].filter(Boolean).join('\n');
      return `<article class="seller-order"><strong>${esc(order.item_name)} × ${order.quantity}</strong>` +
        `<p>${esc(formatMoney(Number(order.amount_total), order.currency))} · ${esc(dateStr(Date.parse(order.created_at)))}</p>` +
        `<address>${esc(addressLines || 'Shipping details unavailable')}</address></article>`;
    }).join('')
    : '<p class="empty">Paid orders for your listings will appear here.</p>';
}

function formatMoney(amount, currency) {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(amount);
  } catch {
    return `${currency} ${Number(amount).toFixed(2)}`;
  }
}

function renderMarketplaceListings() {
  const q = state.marketQ.trim().toLowerCase();
  const listings = state.market.filter((item) =>
    (state.marketCat === 'all' || item.category === state.marketCat) &&
    `${item.name} ${item.seller_name}`.toLowerCase().includes(q)
  );
  const el = $('#marketListings');
  if (!listings.length) {
    el.innerHTML = '<div class="emptybox"><p>No items for sale match your search.</p></div>';
    return;
  }
  el.innerHTML = listings.map((item) => {
    const category = CATS.find((c) => c.id === item.category) || CATS[0];
    const art = `<div class="market-art">${esc(item.collection_name)}</div>`;
    return `<article class="market-card" data-market-id="${esc(item.id)}">${art}<div class="market-body">` +
      `<h3>${esc(item.name)}</h3><p><span class="tag ${category.type}">${esc(category.name)}</span> ${esc(item.item_condition)}</p>` +
      `<p>Sold by ${esc(item.seller_name)}</p>` +
      `<strong class="market-price">${esc(formatMoney(Number(item.sale_price), item.sale_currency))}</strong>` +
      `<p>${item.quantity} available</p><form class="market-buy" data-market-buy>` +
      `<input name="quantity" type="number" min="1" max="${Math.min(99, item.quantity)}" value="1" aria-label="Quantity to buy" required>` +
      `<button class="primary" type="submit">Buy</button></form></div></article>`;
  }).join('');
}

async function showMarketplace() {
  const el = $('#marketListings');
  el.innerHTML = '<div class="emptybox"><p>Loading marketplace…</p></div>';
  const { data, error } = await db.rpc('browse_marketplace');
  if (error) {
    el.innerHTML = '<div class="emptybox"><p>Marketplace listings could not be loaded.</p></div>';
    toast('Could not load marketplace listings: ' + error.message);
    return;
  }
  state.market = data || [];
  renderMarketplaceListings();
}

$('#editUsername').addEventListener('click', () => {
  const current = state.user.username || '';
  const value = prompt('Username (3–24 letters, numbers, or underscores)', current);
  if (value === null) return;
  const username = value.trim().toLowerCase();
  if (!/^[a-z0-9_]{3,24}$/.test(username)) {
    toast('Use a username with 3–24 letters, numbers, or underscores.');
    return;
  }
  if (username === current) return;
  updateUsername(username);
});

async function updateUsername(username) {
  try {
    const { data: available, error: availabilityError } = await db.rpc(
      'username_is_available',
      { p_username: username }
    );
    if (availabilityError) {
      toast('Could not check username availability: ' + availabilityError.message);
      return;
    }
    if (!available) {
      toast('That username is already taken.');
      return;
    }
    const { error } = await db.from('profiles')
      .update({ username })
      .eq('user_id', state.user.id);
    if (error) {
      toast('Could not save your username: ' + error.message);
      return;
    }
    state.user.username = username;
    route();
    toast('Username updated.');
  } catch (error) {
    toast('Could not save your username: ' + error.message);
  }
}

function resetDrop() {
  $('#drop').innerHTML = '<b>+</b><span>Add a photo</span><small>Without one, a plain cover is used.</small>';
}
function showNew() {
  $('#newForm').reset();
  coverData = '';
  $('#formErr').textContent = '';
  resetDrop();
}

function showDetail(id) {
  const c = state.data.cols.find((x) => x.id === id);
  if (!c) { location.hash = '#/profile'; return false; }
  if (state.cur !== id) {
    state.q = ''; state.cat = 'all'; state.sort = 'value';
    $('#q').value = ''; $('#fCat').value = 'all'; $('#fSort').value = 'value';
  }
  state.cur = id;
  $('#dName').textContent = c.name;
  $('#dDesc').textContent = c.desc || '';
  const w = c.items.reduce((s, i) => s + i.value * i.qty, 0);
  $('#dCount').textContent = `${c.items.length} item${c.items.length === 1 ? '' : 's'}, worth ${money(w)}`;
  renderItems();
  return true;
}

function renderItems() {
  const el = $('#items');
  const col = curCol();
  if (!col) return;
  if (!col.items.length) {
    el.innerHTML =
      '<div class="emptybox"><p>No items yet. Add your first card or car to start tracking its worth.</p>' +
      '<div class="row"><button class="primary" data-act="add" type="button">Add your first item</button></div></div>';
    return;
  }
  const q = state.q.trim().toLowerCase();
  const gain = (i) => (i.value - i.paid) * i.qty;
  const sorters = {
    value: (a, b) => b.value * b.qty - a.value * a.qty,
    gain: (a, b) => gain(b) - gain(a),
    new: (a, b) => (b.added || 0) - (a.added || 0),
    name: (a, b) => a.name.localeCompare(b.name),
  };
  const list = col.items
    .filter((i) => (state.cat === 'all' || i.cat === state.cat) && i.name.toLowerCase().includes(q))
    .sort(sorters[state.sort]);
  if (!list.length) {
    el.innerHTML = '<div class="emptybox">No items match your search.</div>';
    return;
  }
  el.innerHTML = list
    .map((i) => {
      const cat = CATS.find((c) => c.id === i.cat) || CATS[0];
      const g = gain(i);
      return (
        `<article class="item" data-id="${esc(i.id)}"><div><h3>${esc(i.name)}</h3>` +
        `<p class="meta"><span class="tag ${cat.type}">${esc(cat.name)}</span> ${esc(i.cond)} · Qty ${i.qty}</p>` +
        (i.forSale && i.salePrice ? `<p class="meta">Listed for ${esc(formatMoney(i.salePrice, i.saleCurrency))} each</p>` : '') +
        (i.notes ? `<p class="note">${esc(i.notes)}</p>` : '') +
        `</div><div class="num"><b>${esc(money(i.value * i.qty))}</b><span class="${g >= 0 ? 'pos' : 'neg'}">${g >= 0 ? '+' : ''}${esc(money(g))}</span></div>` +
        `<div class="acts"><button class="btn-sm" data-act="edit" type="button">Edit</button><button class="btn-sm danger" data-act="del" type="button">Delete</button></div></article>`
      );
    })
    .join('');
}

function renderChart() {
  const h = state.data.history;
  const el = $('#chart');
  if (h.length < 2) {
    el.innerHTML = '<p class="empty">Add or edit items and your collection’s worth over time will appear here.</p>';
    return;
  }
  const W = 600, H = 170, P = 10;
  const vs = h.map((p) => p.v);
  let min = Math.min(...vs), max = Math.max(...vs);
  if (min === max) { min -= 1; max += 1; }
  const x = (i) => P + (i * (W - 2 * P)) / (h.length - 1);
  const y = (v) => H - P - ((v - min) / (max - min)) * (H - 2 * P);
  const pts = h.map((p, i) => `${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
  el.innerHTML =
    `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Collection worth over time">` +
    `<polygon points="${P},${H - P} ${pts} ${W - P},${H - P}" fill="rgba(216,178,48,.15)"/>` +
    `<polyline points="${pts}" fill="none" stroke="#d8b230" stroke-width="3" stroke-linejoin="round"/></svg>` +
    `<div class="axis"><span>${esc(dateStr(h[0].t))}</span><span>Now: ${esc(money(vs[vs.length - 1]))}</span></div>`;
}

function renderBreakdown() {
  const el = $('#breakdown');
  const total = totals().worth;
  const items = allItems();
  const rows = CATS.map((c) => ({
    c,
    v: items.filter((i) => i.cat === c.id).reduce((s, i) => s + i.value * i.qty, 0),
  })).filter((r) => r.v > 0);
  if (!rows.length) {
    el.innerHTML = '<p class="empty">Your brands will show here once you add items.</p>';
    return;
  }
  el.innerHTML = rows
    .sort((a, b) => b.v - a.v)
    .map((r) => `<div class="bar"><div><span>${esc(r.c.name)}</span><span>${esc(money(r.v))}</span></div><i style="width:${((r.v / total) * 100).toFixed(1)}%"></i></div>`)
    .join('');
}

function showDash() {
  const t = totals();
  $('#sWorth').textContent = money(t.worth);
  $('#sPaid').textContent = money(t.paid);
  const g = $('#sGain');
  g.textContent = (t.gain >= 0 ? '+' : '') + money(t.gain);
  g.className = t.gain >= 0 ? 'pos' : 'neg';
  $('#sCount').textContent = t.count;
  $('#currency').value = state.data.currency;
  renderChart();
  renderBreakdown();
}

/* ---------- Routing ---------- */
function route() {
  const h = location.hash || '#/';
  const [path, queryText] = h.slice(1).split('?');
  const query = new URLSearchParams(queryText || '');
  let v = 'home', arg;
  if (path === '/market') v = 'market';
  else if (path === '/profile') v = 'profile';
  else if (path === '/new') v = 'new';
  else if (path === '/dashboard') v = 'dash';
  else if (path.startsWith('/c/')) { v = 'detail'; arg = decodeURIComponent(path.slice(3)); }

  if (!['home', 'market'].includes(v) && !state.user) {
    location.hash = '#/';
    openAuth('login');
    return;
  }
  if (v === 'profile') showProfile();
  if (v === 'market') showMarketplace().catch((error) =>
    toast('Could not load marketplace listings: ' + error.message)
  );
  if (v === 'new') showNew();
  if (v === 'dash') showDash();
  if (v === 'detail' && !showDetail(arg)) return;
  for (const x of VIEWS) $('#view-' + x).hidden = x !== v;
  renderHeader(v);
  window.scrollTo(0, 0);

  if (v === 'market' && query.get('checkout') === 'cancelled' && query.get('session_id')) {
    const sessionId = query.get('session_id');
    if (!state.handledCheckout.has(sessionId)) {
      state.handledCheckout.add(sessionId);
      db.functions.invoke('cancel-checkout', { body: { session_id: sessionId } })
        .then(({ error }) => {
          if (error) functionErrorMessage(error).then((message) =>
            toast('Checkout cancellation: ' + message)
          );
          else toast('Checkout cancelled. The item is available again.');
        })
        .catch((error) => toast('Could not release the reserved item: ' + error.message));
    }
  }
  if (v === 'market' && query.get('checkout') === 'success') {
    toast('Payment complete. Your seller will receive the order details.');
  }
  if (v === 'profile' && ['return', 'refresh'].includes(query.get('connect'))) {
    const connectKey = `connect:${query.get('connect')}`;
    if (!state.handledCheckout.has(connectKey)) {
      state.handledCheckout.add(connectKey);
      db.functions.invoke('connect-account', { body: { action: 'status' } })
        .then(({ data, error }) => {
          if (error) {
            toast('Could not verify Stripe setup: ' + error.message);
            return;
          }
          state.user.stripeChargesEnabled = !!data.charges_enabled;
          state.user.stripeDetailsSubmitted = !!data.details_submitted;
          showProfile();
          toast(data.charges_enabled ? 'Stripe account is ready to receive sales.' : 'Stripe setup is not complete yet.');
        })
        .catch((error) => toast('Could not verify Stripe setup: ' + error.message));
    }
  }
}
window.addEventListener('hashchange', route);

/* ---------- Collections ---------- */
$('#drop').addEventListener('click', () => $('#cover').click());
$('#cover').addEventListener('change', (e) => {
  const f = e.target.files && e.target.files[0];
  if (!f) return;
  if (f.size > 1.5 * 1024 * 1024) {
    $('#formErr').textContent = 'Choose a photo under 1.5 MB.';
    e.target.value = '';
    return;
  }
  const r = new FileReader();
  r.onload = () => {
    coverData = r.result;
    $('#formErr').textContent = '';
    $('#drop').innerHTML = `<img src="${coverData}" alt="Cover preview"><small>Click to change the photo</small>`;
  };
  r.readAsDataURL(f);
});

$('#newForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const name = String(fd.get('name')).trim();
  if (!name) { $('#formErr').textContent = 'Enter a collection name.'; return; }
  if (state.data.cols.some((c) => c.name.toLowerCase() === name.toLowerCase())) {
    $('#formErr').textContent = 'You already have a collection with that name.';
    return;
  }
  const collection = {
    id: uid(),
    name,
    desc: String(fd.get('desc')).trim(),
    cover: coverData,
    items: [],
  };
  try {
    const { error } = await db.from('collections').insert({
      id: collection.id,
      user_id: state.user.id,
      name: collection.name,
      description: collection.desc,
      cover_data: collection.cover,
    });
    if (error) {
      $('#formErr').textContent = 'Could not save this collection: ' + error.message;
      return;
    }
    state.data.cols.push(collection);
    flash = `${name} was added.`;
    go('#/profile');
  } catch (error) {
    $('#formErr').textContent = 'Could not save this collection: ' + error.message;
  }
});

$('#editProfile').addEventListener('click', () => {
  const n = prompt('Profile name', state.data.profile);
  if (n && n.trim()) {
    updateProfileName(n.trim().slice(0, 40)).catch((error) =>
      toast('Could not save your profile: ' + error.message)
    );
  }
});

async function updateProfileName(name) {
  try {
    const { error } = await db.from('profiles')
      .update({ display_name: name })
      .eq('user_id', state.user.id);
    if (error) {
      toast('Could not save your profile: ' + error.message);
      return;
    }
    state.data.profile = name;
    state.user.name = name;
    route();
    toast('Profile updated.');
  } catch (error) {
    toast('Could not save your profile: ' + error.message);
  }
}

$('#delCol').addEventListener('click', async () => {
  const c = curCol();
  if (c && confirm('Delete "' + c.name + '" and its ' + c.items.length + ' items?')) {
    try {
      const { error } = await db.from('collections')
        .delete()
        .eq('id', c.id)
        .eq('user_id', state.user.id);
      if (error) {
        toast('Could not delete this collection: ' + error.message);
        return;
      }
      state.data.cols = state.data.cols.filter((x) => x !== c);
      state.cur = null;
      const entry = snapshot();
      const historySaved = !entry || await saveHistoryEntry(entry);
      go('#/profile');
      if (historySaved) toast('Collection deleted.');
    } catch (error) {
      toast('Could not delete this collection: ' + error.message);
    }
  }
});

$('#cols').addEventListener('click', (e) => {
  if (e.target.closest('[data-act="sample"]')) {
    loadSamples().catch((error) => toast('Could not add sample collections: ' + error.message));
  }
});

/* ---------- Items ---------- */
function openItem(id) {
  const f = $('#itemForm');
  f.reset();
  f.dataset.id = id || '';
  $('#itemTitle').textContent = id ? 'Edit item' : 'Add item';
  f.elements['sale_currency'].value = state.data.currency;
  if (id) {
    const col = curCol();
    const it = col && col.items.find((i) => i.id === id);
    if (!it) return;
    for (const k of ['name', 'cat', 'cond', 'qty', 'paid', 'value', 'notes']) f.elements[k].value = it[k] ?? '';
    f.elements['for_sale'].checked = !!it.forSale;
    f.elements['sale_price'].value = it.salePrice ?? '';
    f.elements['sale_currency'].value = it.saleCurrency || state.data.currency;
  }
  $('#itemDialog').showModal();
}

$('#itemForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const fd = new FormData(f);
  const name = String(fd.get('name')).trim();
  const col = curCol();
  if (!name || !col) return;
  const id = f.dataset.id;
  const old = col.items.find((i) => i.id === id);
  const forSale = fd.get('for_sale') === 'on';
  const salePrice = forSale ? Number(fd.get('sale_price')) : null;
  const saleCurrency = CURRENCIES.includes(fd.get('sale_currency'))
    ? String(fd.get('sale_currency'))
    : state.data.currency;
  if (forSale && (!Number.isFinite(salePrice) || salePrice <= 0 ||
      (saleCurrency === 'JPY' && !Number.isInteger(salePrice)))) {
    toast(saleCurrency === 'JPY'
      ? 'Enter a whole-yen sale price greater than zero.'
      : 'Enter a sale price greater than zero to list this item.');
    return;
  }
  if (forSale && !state.user.stripeChargesEnabled) {
    toast('Connect and finish setting up Stripe before listing items for sale.');
    return;
  }
  const item = {
    id: id || uid(),
    name: name.slice(0, 80),
    cat: CATS.some((c) => c.id === fd.get('cat')) ? fd.get('cat') : CATS[0].id,
    cond: CONDITIONS.includes(fd.get('cond')) ? fd.get('cond') : 'Near mint',
    qty: Math.min(9999, Math.max(0, Number.isFinite(parseInt(fd.get('qty'), 10))
      ? parseInt(fd.get('qty'), 10)
      : 1)),
    paid: Math.max(0, parseFloat(fd.get('paid')) || 0),
    value: Math.max(0, parseFloat(fd.get('value')) || 0),
    notes: String(fd.get('notes')).trim().slice(0, 200),
    added: old ? old.added : Date.now(),
    forSale,
    salePrice,
    saleCurrency,
  };
  const row = {
    id: item.id,
    collection_id: col.id,
    user_id: state.user.id,
    name: item.name,
    category: item.cat,
    item_condition: item.cond,
    quantity: item.qty,
    paid_each: item.paid,
    worth_each: item.value,
    notes: item.notes,
    added_at: new Date(item.added).toISOString(),
    for_sale: item.forSale,
    sale_price: item.salePrice,
    sale_currency: item.saleCurrency,
  };
  try {
    const result = old
      ? await db.from('collection_items').update(row).eq('id', item.id).eq('user_id', state.user.id)
      : await db.from('collection_items').insert(row);
    if (result.error) {
      toast('Could not save this item: ' + result.error.message);
      return;
    }
  } catch (error) {
    toast('Could not save this item: ' + error.message);
    return;
  }
  if (old) col.items[col.items.indexOf(old)] = item;
  else col.items.push(item);
  const entry = snapshot();
  const historySaved = !entry || await saveHistoryEntry(entry);
  $('#itemDialog').close();
  showDetail(state.cur);
  if (historySaved) toast(old ? 'Item updated.' : 'Item added.');
});

$('#items').addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  if (b.dataset.act === 'add') return openItem();
  const row = b.closest('.item');
  const id = row ? row.dataset.id : null;
  if (b.dataset.act === 'edit') openItem(id);
  else if (b.dataset.act === 'del') {
    const col = curCol();
    const it = col && col.items.find((i) => i.id === id);
    if (it && confirm('Delete "' + it.name + '"?')) {
      deleteItem(col, it).catch((error) => toast('Could not delete this item: ' + error.message));
    }
  }
});

async function deleteItem(col, item) {
    try {
      const { error } = await db.from('collection_items')
        .delete()
        .eq('id', item.id)
        .eq('user_id', state.user.id);
      if (error) {
        toast('Could not delete this item: ' + error.message);
        return;
      }
    } catch (error) {
      toast('Could not delete this item: ' + error.message);
    return;
  }
  col.items = col.items.filter((i) => i !== item);
  const entry = snapshot();
    const historySaved = !entry || await saveHistoryEntry(entry);
  showDetail(state.cur);
    if (historySaved) toast('Item deleted.');
}

/* ---------- Samples, export & import ---------- */
async function loadSamples() {
  const mk = (name, cat, cond, paid, value) => ({
    id: uid(), name, cat, cond, qty: 1, paid, value, notes: 'Sample item. Edit or delete me.', added: Date.now(),
  });
  const samples = [
    {
      id: uid(), name: 'Trading cards', desc: 'Illustrated favorites from the binder.', cover: '',
      items: [
        mk('Dragapult ex 165/131', 'pokemon', 'Near mint', 6, 12),
        mk('Dark Magician LOCH-JP001', 'yugioh', 'Mint', 20, 35),
        mk('Stardust Sanctuary LOCH-JP007', 'yugioh', 'Mint', 40, 90),
      ],
    },
    {
      id: uid(), name: 'Die-cast cars', desc: 'Pocket-sized classics.', cover: '',
      items: [mk('Ferrari F40', 'hotwheels', 'Mint', 8, 25), mk('Toyota Supra', 'tomica', 'Excellent', 15, 24)],
    }
  ];
  const collectionRows = samples.map((c) => ({
    id: c.id,
    user_id: state.user.id,
    name: c.name,
    description: c.desc,
    cover_data: c.cover,
  }));
  const { error: collectionError } = await db.from('collections').insert(collectionRows);
  if (collectionError) {
    toast('Could not add sample collections: ' + collectionError.message);
    return;
  }
  const itemRows = samples.flatMap((c) => c.items.map((i) => ({
    id: i.id,
    collection_id: c.id,
    user_id: state.user.id,
    name: i.name,
    category: i.cat,
    item_condition: i.cond,
    quantity: i.qty,
    paid_each: i.paid,
    worth_each: i.value,
    notes: i.notes,
    added_at: new Date(i.added).toISOString(),
  })));
  const { error: itemError } = await db.from('collection_items').insert(itemRows);
  if (itemError) {
    const { error: rollbackError } = await db.from('collections')
      .delete()
      .eq('user_id', state.user.id)
      .in('id', samples.map((c) => c.id));
    toast(rollbackError
      ? 'Could not add sample items: ' + itemError.message + '. Cleanup also failed: ' + rollbackError.message
      : 'Could not add sample items: ' + itemError.message);
    return;
  }
  state.data.cols.push(...samples);
  const entry = snapshot();
  const historySaved = !entry || await saveHistoryEntry(entry);
  showProfile();
  if (historySaved) toast('Sample collections added. Edit the values to match yours.');
}

function download(filename, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportCsv() {
  const cell = (v) => {
    let s = String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s; // avoid spreadsheet formula injection
    return '"' + s.replace(/"/g, '""') + '"';
  };
  const rows = [['Collection', 'Name', 'Brand', 'Condition', 'Quantity', 'Paid each', 'Worth each', 'Notes']];
  for (const c of state.data.cols) {
    for (const i of c.items) {
      const cat = CATS.find((x) => x.id === i.cat);
      rows.push([c.name, i.name, cat ? cat.name : i.cat, i.cond, i.qty, i.paid, i.value, i.notes]);
    }
  }
  download('collechive-collection.csv', rows.map((r) => r.map(cell).join(',')).join('\n'), 'text/csv');
}

function cleanItem(r) {
  if (!r || typeof r.name !== 'string' || !CATS.some((c) => c.id === r.cat)) return null;
  const saleCurrency = CURRENCIES.includes(r.saleCurrency) ? r.saleCurrency : state.data.currency;
  const numericSalePrice = Number(r.salePrice);
  const validSalePrice = Number.isFinite(numericSalePrice) &&
    numericSalePrice > 0 &&
    (saleCurrency !== 'JPY' || Number.isInteger(numericSalePrice));
  const forSale = r.forSale === true && validSalePrice;
  const salePrice = forSale ? numericSalePrice : null;
  return {
    id: uid(),
    name: r.name.slice(0, 80),
    cat: r.cat,
    cond: CONDITIONS.includes(r.cond) ? r.cond : 'Near mint',
    qty: Math.min(9999, Math.max(0, Number.isFinite(parseInt(r.qty, 10))
      ? parseInt(r.qty, 10)
      : 1)),
    paid: Math.max(0, Number(r.paid) || 0),
    value: Math.max(0, Number(r.value) || 0),
    notes: typeof r.notes === 'string' ? r.notes.slice(0, 200) : '',
    added: Date.now(),
    forSale,
    salePrice,
    saleCurrency,
  };
}

function importBackup(file) {
  const reader = new FileReader();
  reader.onload = async () => {
    let restored;
    try {
      const p = JSON.parse(reader.result);
      let cols;
      if (p && Array.isArray(p.cols)) {
        cols = p.cols
          .slice(0, 200)
          .filter((c) => c && typeof c.name === 'string')
          .map((c) => ({
            id: uid(),
            name: c.name.slice(0, 40),
            desc: String(c.desc || '').slice(0, 140),
            cover: typeof c.cover === 'string' && c.cover.startsWith('data:image/') ? c.cover : '',
            items: (Array.isArray(c.items) ? c.items : []).slice(0, 5000).map(cleanItem).filter(Boolean),
          }));
      } else {
        // Older backups were a flat list of items.
        const arr = Array.isArray(p) ? p : p && p.items;
        if (!Array.isArray(arr)) throw new Error('bad');
        cols = [{ id: uid(), name: 'Imported items', desc: '', cover: '', items: arr.slice(0, 5000).map(cleanItem).filter(Boolean) }];
      }
      if (!confirm('Restoring replaces your current collections. Continue?')) return;
      restored = {
        profile: p && typeof p.profile === 'string' && p.profile.trim()
          ? p.profile.slice(0, 40)
          : state.data.profile,
        currency: p && CURRENCIES.includes(p.currency) ? p.currency : state.data.currency,
        cols,
        history: [],
      };
      if (p && Array.isArray(p.history)) {
        restored.history = p.history
          .filter((h) => h && Number.isFinite(h.t) && Number.isFinite(h.v))
          .slice(-200)
          .map((h) => ({ id: uid(), t: h.t, v: h.v }));
      }
    } catch {
      toast('That file is not a valid Collechive backup.');
      return;
    }

    try {
      const { error } = await db.rpc('restore_collechive_data', {
        p_data: {
          profile: restored.profile,
          currency: restored.currency,
          cols: restored.cols,
          history: restored.history,
        },
      });
      if (error) {
        toast('Could not restore this backup: ' + error.message);
        return;
      }
      state.data = restored;
      state.user.name = restored.profile;
      const entry = snapshot();
      const historySaved = !entry || await saveHistoryEntry(entry);
      showDash();
      if (historySaved) toast('Backup restored.');
    } catch (error) {
      toast('Could not restore this backup: ' + error.message);
    }
  };
  reader.readAsText(file);
}

/* ---------- Wiring ---------- */
function fillSelect(sel, options, withAll) {
  sel.innerHTML =
    (withAll ? '<option value="all">All brands</option>' : '') +
    options.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
}

$('#marketListings').addEventListener('submit', async (e) => {
  const form = e.target.closest('[data-market-buy]');
  if (!form) return;
  e.preventDefault();
  if (!state.user) {
    openAuth('signup', '#/market');
    return;
  }
  const card = form.closest('[data-market-id]');
  const quantity = Number(new FormData(form).get('quantity'));
  const item = state.market.find((listing) => listing.id === card?.dataset.marketId);
  if (!item || !Number.isInteger(quantity) || quantity < 1 || quantity > Math.min(99, item.quantity)) {
    toast('Choose a valid quantity that is still available.');
    return;
  }
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  button.textContent = 'Opening checkout…';
  try {
    const { data, error } = await db.functions.invoke('create-checkout-session', {
      body: { item_id: item.id, quantity },
    });
    if (error) throw error;
    const checkoutUrl = new URL(data?.url || '');
    if (checkoutUrl.protocol !== 'https:' || checkoutUrl.hostname !== 'checkout.stripe.com') {
      throw new Error('Stripe returned an invalid checkout URL.');
    }
    location.assign(checkoutUrl.href);
  } catch (error) {
    toast('Could not start checkout: ' + await functionErrorMessage(error));
    button.disabled = false;
    button.textContent = 'Buy';
  }
});

$('#connectStripe').addEventListener('click', async (e) => {
  const button = e.currentTarget;
  button.disabled = true;
  try {
    const { data, error } = await db.functions.invoke('connect-account', {
      body: { action: 'onboard', country: $('#sellerCountry').value },
    });
    if (error) throw error;
    const url = new URL(data?.url || '');
    if (url.protocol !== 'https:' || url.hostname !== 'connect.stripe.com') {
      throw new Error('Stripe returned an invalid setup URL.');
    }
    location.assign(url.href);
  } catch (error) {
    toast('Could not open Stripe setup: ' + await functionErrorMessage(error));
    button.disabled = false;
  }
});

async function init() {
  fillSelect($('#fCat'), CATS.map((c) => [c.id, c.name]), true);
  fillSelect($('#marketCat'), CATS.map((c) => [c.id, c.name]), true);
  fillSelect($('#itemCat'), CATS.map((c) => [c.id, c.name]));
  fillSelect($('#itemCond'), CONDITIONS.map((c) => [c, c]));
  $('#itemCond').value = 'Near mint';
  fillSelect($('#currency'), CURRENCIES.map((c) => [c, c]));
  fillSelect($('#saleCurrency'), CURRENCIES.map((c) => [c, c]));

  $('#nav').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-nav]');
    if (!b) return;
    if (b.dataset.nav === 'logout') await signOut();
    else openAuth(b.dataset.nav === 'signup' ? 'signup' : 'login');
  });
  $('#ctaMain').addEventListener('click', () => {
    if (state.user) go('#/profile');
    else openAuth('signup');
  });
  $('#ctaSecond').addEventListener('click', () => openAuth('login'));
  document.addEventListener('click', (e) => {
    const c = e.target.closest('[data-close]');
    if (c) c.closest('dialog').close();
  });

  $('#addBtn').addEventListener('click', () => openItem());
  $('#marketSearch').addEventListener('input', (e) => {
    state.marketQ = e.target.value;
    renderMarketplaceListings();
  });
  $('#marketCat').addEventListener('change', (e) => {
    state.marketCat = e.target.value;
    renderMarketplaceListings();
  });
  $('#q').addEventListener('input', (e) => { state.q = e.target.value; renderItems(); });
  $('#fCat').addEventListener('change', (e) => { state.cat = e.target.value; renderItems(); });
  $('#fSort').addEventListener('change', (e) => { state.sort = e.target.value; renderItems(); });
  $('#currency').addEventListener('change', async (e) => {
    const previous = state.data.currency;
    const currency = e.target.value;
    try {
      const { error } = await db.from('profiles')
        .update({ currency })
        .eq('user_id', state.user.id);
      if (error) {
        e.target.value = previous;
        toast('Could not save your currency: ' + error.message);
        return;
      }
      state.data.currency = currency;
      showDash();
    } catch (error) {
      e.target.value = previous;
      toast('Could not save your currency: ' + error.message);
    }
  });

  $('#expCsv').addEventListener('click', exportCsv);
  $('#expJson').addEventListener('click', () =>
    download(
      'collechive-backup.json',
      JSON.stringify({ profile: state.data.profile, currency: state.data.currency, cols: state.data.cols, history: state.data.history }, null, 2),
      'application/json'
    )
  );
  $('#impBtn').addEventListener('click', () => $('#impFile').click());
  $('#impFile').addEventListener('change', (e) => {
    if (e.target.files[0]) importBackup(e.target.files[0]);
    e.target.value = '';
  });

  const { data, error } = await db.auth.getSession();
  if (error) {
    toast('Could not restore your sign-in: ' + error.message);
  } else if (data.session) {
    try {
      await loadAccount(data.session.user);
    } catch (loadError) {
      toast('Could not load your account data: ' + loadError.message);
    }
  }
  route();
}

init().catch((error) => {
  toast('Could not initialize the app: ' + error.message);
  route();
});