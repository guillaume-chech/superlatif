{
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const euros = n => `${n}\u00a0€`;

const MESSAGES = {
  name_taken: "Ce nom a déjà signé. Si c'est toi, reprends l'appareil de ton premier vote. Sinon, ajoute une initiale.",
  bad_name: 'Ce nom est vide ou trop long.',
  bad_amount: 'Mise un montant entier entre 1 et 500 euros.',
  bad_image: 'Cette image ne passe pas. Essaies-en une autre.',
  too_many: 'Tu as déjà proposé cinq coupes, ou la collection est complète.',
  unknown_cut: 'Cette coupe a été retirée.',
  closed: 'Les enchères sont terminées.'
};
const OFFLINE = 'Le site ne répond pas. Vérifie ta connexion et réessaie.';

// The token is the only proof of who is voting: it stays in this browser.
const TOKEN_KEY = 'super-la-tif-token';
let token = null;
try { token = localStorage.getItem(TOKEN_KEY); } catch {}
function keepToken(value) {
  token = value;
  try { value ? localStorage.setItem(TOKEN_KEY, value) : localStorage.removeItem(TOKEN_KEY); } catch {}
}

async function call(name, args = {}) {
  let res, body;
  try {
    res = await fetch(`${CONFIG.url}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: { apikey: CONFIG.key, 'Content-Type': 'application/json' },
      body: JSON.stringify(args)
    });
    const text = await res.text();
    body = text ? JSON.parse(text) : null;
  } catch { throw new Error(OFFLINE); }
  if (!res.ok) {
    if (body?.message === 'unknown_person') { keepToken(null); state.me = null; throw new Error('Ta signature a expiré. Ferme cette fenêtre et recommence.'); }
    throw new Error(MESSAGES[body?.message] || OFFLINE);
  }
  return body;
}

let state = null, shown = '', betId, afterSign, photo = '', fresh = 0;
const images = new Map();

async function loadImage(id) {
  if (images.has(id)) return;
  images.set(id, '');
  try { images.set(id, await call('tif_image', { p_cut: id }) || ''); } catch { images.delete(id); return; }
  const img = document.querySelector(`img[data-cut="${id}"]`);
  if (img && images.get(id)) img.src = images.get(id);
}

async function refresh() {
  const next = await call('tif_state', { p_token: token });
  if (token && !next.me) keepToken(null);
  state = next;
  render();
}

function deadline() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('fr-FR', {
    timeZone: 'Europe/Paris', day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date(state.closes_at)).map(p => [p.type, p.value]));
  const day = parts.day === '1' ? '1er' : parts.day, minutes = parts.minute === '00' ? '' : ` ${parts.minute}`;
  return `${day} ${parts.month} ${parts.year} à ${+parts.hour} h${minutes}`;
}

function render() {
  const now = JSON.stringify(state);
  if (now === shown && !fresh) return;
  shown = now;
  const focused = document.activeElement?.dataset?.bet;
  const [first] = state.cuts;
  $('end').textContent = !state.closed ? `Fin des enchères le ${deadline()}`
    : first?.total ? `Enchères terminées, coupe gagnante : ${first.name}` : 'Enchères terminées';
  $('grid').innerHTML = state.cuts.map(c => `<li class="slot${c.id === fresh ? ' new' : ''}"><div class="stk"><div class="num cap">N° ${c.id}</div>
<div class="pic"><img data-cut="${c.id}" alt="${esc(c.name)}"${images.get(c.id) ? ` src="${esc(images.get(c.id))}"` : ''}></div><h3>${esc(c.name)}</h3><p class="cap by">Par ${esc(c.by)}</p></div>
<div class="row"><div class="pot">${euros(c.total)}</div>${state.closed ? '' :
    `<button class="go" data-bet="${c.id}" aria-label="${c.mine ? 'Changer ton vote pour' : 'Voter pour'} ${esc(c.name)}">${c.mine ? 'Changer' : 'Voter'}</button>`}</div></li>`).join('')
    + (state.closed ? '' : `<li class="slot empty"><button id="add"><b>${state.next_id}</b>Proposer une nouvelle coupe</button></li>`);
  $('generous').hidden = !state.top.length;
  $('top').innerHTML = state.top.map(p => `<li>${esc(p.name)}<span>${euros(p.total)}</span></li>`).join('');
  state.cuts.forEach(c => loadImage(c.id));
  if (focused) document.querySelector(`[data-bet="${focused}"]`)?.focus();
  fresh = 0;
}

const signed = next => state.me ? next() : openName(next);
function openName(next) {
  afterSign = next; $('name').value = state.me || ''; $('eName').textContent = ''; $('dName').showModal();
}
function openBet(id) {
  const cut = state.cuts.find(c => c.id === id);
  if (!cut) return;
  betId = id;
  $('tB').textContent = cut.name; $('as').textContent = state.me; $('eBet').textContent = '';
  $('amount').value = cut.mine || 10; $('drop').hidden = !cut.mine;
  showPot(); $('dBet').showModal();
}
function showPot() {
  const cut = state.cuts.find(c => c.id === betId);
  if (cut) $('effect').textContent = `La cagnotte passe à ${euros(cut.total - (cut.mine || 0) + (+$('amount').value || 0))}.`;
}

// Runs one write at a time and shows its error inside the dialog.
async function submit(form, errorId, work) {
  const buttons = form.querySelectorAll('.go, #drop');
  $(errorId).textContent = '';
  buttons.forEach(b => b.disabled = true);
  try { await work(); } catch (e) { $(errorId).textContent = e.message; }
  finally { buttons.forEach(b => b.disabled = false); }
}
// The write is saved by now, so a failed refresh must not look like a failed write.
const refreshQuietly = () => refresh().catch(() => {});

const vote = amount => submit($('fBet'), 'eBet', async () => {
  await call('tif_vote', { p_token: token, p_cut: betId, p_amount: amount });
  fresh = betId;
  $('dBet').close();
  await refreshQuietly();
  document.querySelector(`[data-bet="${betId}"]`)?.focus();
});

$('chips').innerHTML = [5, 10, 20, 50].map(v => `<button type="button" data-v="${v}">${euros(v)}</button>`).join('');
document.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.bet) signed(() => openBet(+b.dataset.bet));
  else if ('x' in b.dataset) b.closest('dialog').close();
  else if (b.dataset.v) { $('amount').value = b.dataset.v; showPot(); }
  else if (b.id === 'add') signed(() => { $('eAdd').textContent = ''; $('dAdd').showModal(); });
  else if (b.id === 'who') { $('dBet').close(); openName(() => openBet(betId)); }
  else if (b.id === 'drop') vote(0);
});
$('amount').addEventListener('input', showPot);
$('fBet').addEventListener('submit', e => { e.preventDefault(); vote(+$('amount').value); });

$('fName').addEventListener('submit', e => {
  e.preventDefault();
  submit($('fName'), 'eName', async () => {
    const name = $('name').value;
    if (state.me) await call('tif_rename', { p_token: token, p_name: name });
    else keepToken(await call('tif_sign', { p_name: name }));
    state.me = name.trim().replace(/\s+/g, ' ');
    $('dName').close();
    await refreshQuietly();
    afterSign();
  });
});

$('file').addEventListener('change', async () => {
  photo = ''; $('prev').hidden = true; $('eAdd').textContent = '';
  const file = $('file').files[0];
  if (!file) return;
  try {
    const bitmap = await createImageBitmap(file), canvas = document.createElement('canvas');
    canvas.width = 480; canvas.height = 600;
    const scale = Math.max(480 / bitmap.width, 600 / bitmap.height), w = bitmap.width * scale, h = bitmap.height * scale;
    const pen = canvas.getContext('2d');
    pen.fillStyle = '#fff'; pen.fillRect(0, 0, 480, 600);
    pen.drawImage(bitmap, (480 - w) / 2, (600 - h) / 2, w, h);
    photo = canvas.toDataURL('image/jpeg', .8);
    $('prev').src = photo; $('prev').hidden = false;
  } catch { $('eAdd').textContent = 'Ce fichier ne se lit pas comme une image. Essaie un JPEG ou un PNG.'; }
});
$('fAdd').addEventListener('submit', e => {
  e.preventDefault();
  submit($('fAdd'), 'eAdd', async () => {
    if (!photo) throw new Error('Ajoute une image pour que le coiffeur sache quoi faire.');
    const id = await call('tif_propose', { p_token: token, p_name: $('cut').value, p_image: photo });
    images.set(id, photo); fresh = id; photo = '';
    $('fAdd').reset(); $('prev').hidden = true; $('dAdd').close();
    await refreshQuietly();
    document.querySelector(`[data-bet="${id}"]`)?.focus();
  });
});

async function poll() {
  if (!document.hidden && !document.querySelector('dialog[open]')) {
    try { await refresh(); $('down').hidden = true; } catch { $('down').hidden = false; }
  }
}
$('down').textContent = OFFLINE;
poll();
setInterval(poll, 15000);
document.addEventListener('visibilitychange', poll);
}
