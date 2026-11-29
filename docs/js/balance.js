'use strict';

// Страница «Баланс» в «Финансах»: свои балансы, пополнение, снятие, переводы, история операций

// ---------- Данные ----------
// accounts.items: [{id, name, at, cur, curs}] — балансы, пачками в ключах acc_0, acc_1, …
//   cur — основная валюта (USD, EUR, PLN; нет — гривна), она крупно на карточке;
//   curs — другие валюты, добавленные в этот баланс
// moves.items: [{id, k, acc, to, a, a2, c, c2, t, n}] — операции, пачками в ключах mov_0, mov_1, …
//   k — вид: start (начальная сумма), in (пополнение), out (снятие), move (перевод acc → to),
//   fix (поправка до точной суммы, a со знаком); a — копейки, t — когда, n — комментарий;
//   c — валюта на балансе acc, c2 — на балансе to (нет — основная валюта баланса);
//   a2 — сколько пришло на to, если валюты разные (обмен)
// Сумма нигде не хранится: баланс в каждой валюте — это его операции в ней, а в гривнах ещё
// минус расходы, списанные с него (e.b), и плюс-минус возвраты долгов через него (p.b, debts.js).
// Поэтому изменённый или удалённый расход или возврат сразу отражается на балансе

const accounts = makeBucket('acc_');
const moves = makeBucket('mov_');
const ACC_NAME_MAX = 24;

modules.balance = {
  load(raw) {
    accounts.load(raw);
    moves.load(raw);
  },
};

function findAccount(id) {
  return id ? accounts.find(id) : null;
}

function accountName(id) {
  const acc = findAccount(id);
  return acc ? esc(acc.name) : '';
}

// Основная валюта баланса; у старых и гривневых она не записана
function accCur(id) {
  const acc = findAccount(id);
  return (acc && acc.cur) || 'UAH';
}

function curSign(cur) {
  return CURRENCIES[cur].sign;
}

// «Доллар · $»
function curLabel(cur) {
  return `${t(CURRENCIES[cur].name)} · ${curSign(cur)}`;
}

// Валюта операции: m.c — на балансе acc, m.c2 — на балансе to
function moveCur(m) {
  return m.c || accCur(m.acc);
}

function moveCur2(m) {
  return m.c2 || accCur(m.to);
}

// Из чего состоит операция: какой баланс, в какой валюте и на сколько меняется.
// При обмене на баланс to приходит a2 в его валюте
function moveLegs(m) {
  if (m.k === 'move') return [{ acc: m.acc, cur: moveCur(m), d: -m.a }, { acc: m.to, cur: moveCur2(m), d: m.a2 || m.a }];
  return [{ acc: m.acc, cur: moveCur(m), d: m.k === 'out' ? -m.a : m.a }];
}

// Сколько на балансе id в валюте cur (по умолчанию — в основной)
function balanceOf(id, cur = accCur(id)) {
  const moved = moves.items.reduce((total, m) => total + moveLegs(m)
    .filter((leg) => leg.acc === id && leg.cur === cur)
    .reduce((s, leg) => s + leg.d, 0), 0);
  if (cur !== 'UAH') return moved;
  const repaid = debtPays(id).reduce((total, { debt, pay }) => total + payDelta(debt, pay), 0);
  return moved - sum(expenses.items.filter((e) => e.b === id)) + repaid;
}

// Валюты баланса: основная, потом добавленные и те, в которых что-то лежит, — в порядке ₴ $ € zł
function accCurrencies(id) {
  const acc = findAccount(id);
  const base = accCur(id);
  const added = (acc && acc.curs) || [];
  return [base, ...Object.keys(CURRENCIES).filter((cur) => cur !== base && (added.includes(cur) || balanceOf(id, cur) !== 0))];
}

// Расходы и возвраты долгов в гривнах — списывать их можно с балансов, где есть гривны
function uahAccounts() {
  return accounts.items.filter((acc) => accCurrencies(acc.id).includes('UAH'));
}

// Сумма всех балансов в одной валюте (по умолчанию — в гривнах)
function totalBalance(cur = 'UAH') {
  return accounts.items.reduce((total, acc) => total + balanceOf(acc.id, cur), 0);
}

// Другие валюты, которые есть в балансах: [{ cur, kop }] — в порядке доллар, евро, злотый
function otherTotals() {
  return Object.keys(CURRENCIES)
    .filter((cur) => cur !== 'UAH' && accounts.items.some((acc) => accCurrencies(acc.id).includes(cur)))
    .map((cur) => ({ cur, kop: totalBalance(cur) }));
}

// Все деньги одной строкой: «4 700 ₴ · 250 $»
function totalsText() {
  return [formatMoney(totalBalance()), ...otherTotals().map((o) => formatMoney(o.kop, o.cur))].join(' · ');
}

// Что происходило с балансом (или со всеми): операции, списанные расходы и возвраты долгов, свежие сверху
function historyItems(id) {
  return [
    ...moves.items.filter((m) => !id || m.acc === id || m.to === id),
    ...expenses.items.filter((e) => e.b && (!id || e.b === id)),
    ...debtPays(id).map(({ debt, pay }) => ({ debt, pay, t: pay.t })),
  ].sort((a, b) => b.t - a.t);
}

// С какого баланса списан последний расход — такой и предложим в следующий раз
function lastPaidFrom() {
  const paid = expenses.items.filter((e) => e.b && findAccount(e.b)).sort((a, b) => b.t - a.t);
  return paid.length ? paid[0].b : '';
}

// Строка выбора баланса для расходов и долгов: они в гривнах, поэтому только балансы с гривнами.
// none — подпись пункта «без баланса», если он нужен
function accountPick(title, value, none) {
  const options = uahAccounts().map((acc) => ({
    key: acc.id,
    label: accCurrencies(acc.id).length > 1 ? `${acc.name} · ${curSign('UAH')}` : acc.name,
  }));
  if (none) options.push({ key: 'none', label: none });
  return { title, value: options.some((o) => o.key === value) ? value : options[0].key, options };
}

// Пары «баланс + валюта» — между ними ходят деньги. У баланса с одной валютой в подписи
// только название (и знак, если валюта не гривна)
function wallets() {
  return accounts.items.flatMap((acc) => {
    const curs = accCurrencies(acc.id);
    return curs.map((cur) => ({
      key: `${acc.id}|${cur}`,
      acc: acc.id,
      cur,
      label: curs.length > 1 || cur !== 'UAH' ? `${acc.name} · ${curSign(cur)}` : acc.name,
    }));
  });
}

function walletOf(key) {
  const [acc, cur] = key.split('|');
  return { acc, cur };
}

// Строка выбора «баланс и валюта» в окне ввода
function walletPick(title, value) {
  const options = wallets().map((w) => ({ key: w.key, label: w.label }));
  return { title, value: options.some((o) => o.key === value) ? value : options[0].key, options };
}

// Строка выбора валюты: list — из каких, value — какая выбрана
function currencyPick(list = Object.keys(CURRENCIES), value = list[0]) {
  return { title: t('Валюта'), value, options: list.map((key) => ({ key, label: curLabel(key) })) };
}

// Все пары в одной валюте — тогда в окне ввода можно сразу написать её знак
function oneCurrencySign() {
  const curs = new Set(wallets().map((w) => w.cur));
  return curs.size === 1 ? curSign([...curs][0]) : null;
}

function confirmDeleteMove() {
  return confirmDialog(t('Удалить операцию?'));
}

function deleteMoveData(id) {
  flash = 'total';
  moves.items = moves.items.filter((m) => m.id !== id);
  return moves.save();
}

deleters.move = { confirm: confirmDeleteMove, remove: deleteMoveData };

// Удалить баланс: его история уходит, расходы остаются просто расходами.
// Переводы с другими балансами превращаются у них в пополнение и снятие — их суммы и валюты не меняются
async function deleteAccountData(id) {
  moves.items = moves.items
    .filter((m) => (m.k === 'move' ? !(m.acc === id && m.to === id) : m.acc !== id))
    .map((m) => {
      if (m.k !== 'move' || (m.acc !== id && m.to !== id)) return m;
      const fromDeleted = m.acc === id;
      const other = fromDeleted ? m.to : m.acc;
      const left = { id: m.id, k: fromDeleted ? 'in' : 'out', acc: other, a: fromDeleted ? (m.a2 || m.a) : m.a, t: m.t, n: m.n };
      const cur = fromDeleted ? moveCur2(m) : moveCur(m);
      if (cur !== accCur(other)) left.c = cur;
      return left;
    });
  expenses.items.filter((e) => e.b === id).forEach((e) => { delete e.b; });
  debtPays(id).forEach(({ pay }) => { delete pay.b; });
  accounts.items = accounts.items.filter((acc) => acc.id !== id);
  await moves.save();
  await expenses.save();
  await debts.save();
  await accounts.save();
}

// ---------- Отображение ----------

const MOVE_TITLES = {
  start: 'Начальная сумма', in: 'Пополнение', out: 'Снятие', move: 'Перевод', fix: 'Поправка суммы',
};
const MOVE_SIGNS = { start: '+', in: '+', out: '−', move: '→', fix: '=' };

// «+1 000 ₴», «−250 $»
function signedMoney(kop, cur) {
  return `${kop < 0 ? '−' : '+'}${formatMoney(Math.abs(kop), cur)}`;
}

// Лента: «Общий баланс», свои балансы и круглый плюсик
function accountChipsHtml(route) {
  const chip = (key, name) => `
    <button class="chip${(route.acc || 'all') === key ? ' active' : ''}" data-act="set-account" data-key="${key}">${name}</button>`;
  return `
    <div class="chips">
      ${chip('all', t('Общий баланс'))}
      ${accounts.items.map((acc) => chip(acc.id, esc(acc.name))).join('')}
      <button class="chip-plus" data-act="new-account" aria-label="${t('Новый баланс')}">${plusIcon()}</button>
    </div>`;
}

function balanceCardHtml(route) {
  const acc = findAccount(route.acc);
  // Основная валюта крупно, другие — столбиком справа, помельче. На общем балансе крупно гривны
  const total = acc ? formatMoney(balanceOf(acc.id), accCur(acc.id)) : formatMoney(totalBalance());
  const others = acc
    ? accCurrencies(acc.id).slice(1).map((cur) => ({ cur, kop: balanceOf(acc.id, cur) }))
    : otherTotals();
  const othersHtml = others.length
    ? `<span class="total-other">${others.map((o) => `<span>${formatMoney(o.kop, o.cur)}</span>`).join('')}</span>`
    : '';
  const count = historyItems(route.acc).length;
  const note = acc
    ? (count ? plural(count, ['операция', 'операции', 'операций']) : t('Операций пока нет'))
    : (accounts.items.length ? plural(accounts.items.length, ['баланс', 'баланса', 'балансов']) : t('Нажми ＋, чтобы добавить первый баланс'));
  const dots = icon('<circle cx="6" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="18" cy="12" r="1"/>');
  // На общем балансе сбоку — сколько останется, если вернуть свои долги (долги мне не считаем)
  const owe = debtsTotal('out');
  const net = !acc && accounts.items.length && owe
    ? `<span class="total-net">${t('С учётом долгов')} <b>${formatMoney(totalBalance() - owe)}</b></span>`
    : '';
  return `
    <div class="total-card">
      ${acc ? `<button class="more-btn" data-act="acc-menu" aria-label="${t('Настройки')}">${dots}</button>` : ''}
      <p class="total-head">${acc ? esc(acc.name) : t('Общий баланс')}</p>
      <div class="total-row">
        <b class="total-sum${sumSize(total)}${takeFlash('total') ? ' swap' : ''}">${total}</b>
        ${othersHtml}
      </div>
      <div class="total-foot">
        <span class="total-sub">${note}</span>
        ${net}
      </div>
    </div>`;
}

// Пополнить, Снять и — если есть между чем — Перевод (в том числе обмен внутри одного баланса)
function balanceActionsHtml() {
  if (!accounts.items.length) return '';
  const button = (act, path, label) => `
    <button class="btn quick-btn" data-act="${act}">${icon(path)}${label}</button>`;
  return `
    <div class="quick-btns bal-actions">
      ${button('bal-add', '<path d="M12 5v14M5 12h14"/>', t('Пополнить'))}
      ${button('bal-take', '<path d="M5 12h14"/>', t('Снять'))}
      ${wallets().length > 1 ? button('bal-transfer', '<path d="M4 8h14M14 4l4 4-4 4M20 16H6M10 12l-4 4 4 4"/>', t('Перевод')) : ''}
    </div>`;
}

function moveRowHtml(m, route, n) {
  const acc = route.acc;
  const inside = m.k === 'move' && m.acc === m.to; // обмен внутри одного баланса
  const where = m.k === 'move' && !inside ? `${accountName(m.acc)} → ${accountName(m.to)}` : acc ? '' : accountName(m.acc);
  const note = [where, m.n ? esc(m.n) : ''].filter(Boolean).join(' · ');
  const exchange = m.k === 'move' && moveCur(m) !== moveCur2(m);
  // Перевод не меняет общий баланс: в общей истории — просто сумма, без знака; обмен — обе суммы.
  // Обмен внутри одного баланса так же показан и в его истории
  let amount;
  if (m.k === 'move' && (!acc || inside)) {
    const sent = formatMoney(m.a, moveCur(m));
    amount = exchange ? `${sent} → ${formatMoney(m.a2 || m.a, moveCur2(m))}` : sent;
  } else {
    const leg = moveLegs(m).find((l) => l.acc === (acc || m.acc));
    amount = signedMoney(leg.d, leg.cur);
  }
  return `
    <div class="swipe${takeFlash(m.id) ? ' appear' : ''}" style="--i:${n}">
      <button class="swipe-del" data-act="swipe-delete" data-kind="move" data-id="${m.id}">${t('Удалить')}</button>
      <div class="row static">
        ${avatar(MOVE_SIGNS[m.k])}
        <span class="title-wrap">
          <span class="title">${exchange ? t('Обмен') : t(MOVE_TITLES[m.k])}</span>
          ${note ? `<span class="subtitle">${note}</span>` : ''}
        </span>
        <span class="meta amount">${amount}</span>
      </div>
    </div>`;
}

function spentRowHtml(e, route) {
  const cat = findCat(e.c);
  const note = [route.acc ? '' : accountName(e.b), e.n ? esc(e.n) : ''].filter(Boolean).join(' · ');
  return `
    <button class="row" data-act="open-expense" data-id="${e.id}">
      ${avatar(cat.name)}
      <span class="title-wrap">
        <span class="title">${esc(cat.name)}</span>
        ${note ? `<span class="subtitle">${note}</span>` : ''}
      </span>
      <span class="meta amount">${signedMoney(-e.a)}</span>
    </button>`;
}

// История по дням с листанием
function historyHtml(route) {
  const list = historyItems(route.acc);
  if (!list.length) return '';
  return groupedPage(list, route, (item) => {
    const key = dayKey(new Date(item.t));
    return { key, label: dayLabelLong(key) };
  }, (item, n) => {
    if (item.debt) return debtHistoryRowHtml(item, route);
    return item.k ? moveRowHtml(item, route, n) : spentRowHtml(item, route);
  });
}

// Всё, что под лентой балансов: сумма, кнопки и история
function accountBlockHtml(route) {
  return `
    ${balanceCardHtml(route)}
    ${balanceActionsHtml()}
    <div class="paged">${historyHtml(route)}</div>`;
}

function balancePageHtml(route) {
  return `
    ${accountChipsHtml(route)}
    <div class="account-box paged">${accountBlockHtml(route)}</div>`;
}

// ---------- Действия ----------

// Поля суммы и комментария. sign — знак валюты в подсказке; нет — просто «Сумма»
function moveFields(sign) {
  return [
    { placeholder: sign ? t('Сумма, {0}', sign) : t('Сумма'), max: 14, inputmode: 'decimal', check: checkAmount },
    { placeholder: t('Комментарий — необязательно'), max: NOTE_MAX, optional: true },
  ];
}

// Валюту записываем в операцию, только если она не основная у баланса
function withCur(move, cur) {
  if (cur !== accCur(move.acc)) move.c = cur;
  return move;
}

// withAccounts — вместе с операцией сохранить и балансы (например, в баланс добавилась валюта)
function saveMove(move, withAccounts = false) {
  const route = currentRoute();
  route.page = 0;
  flash = new Set([move.id, 'total']);
  return commit(async () => {
    moves.items.push(move);
    await moves.save();
    if (withAccounts) await accounts.save();
  });
}

// Пополнить или снять. На «Общем балансе» спрашиваем, какой баланс и валюту.
// На балансе пополнить можно в любой валюте (новая сразу появится на карточке),
// а снять — только из тех, что в нём есть
async function askMove(k, title) {
  const id = currentRoute().acc;
  const curs = id ? accCurrencies(id) : null;
  let picks = [];
  let sign = null;
  if (!id) {
    picks = [walletPick(t('Баланс'), `${lastPaidFrom()}|UAH`)];
    sign = oneCurrencySign();
  } else if (k === 'in') {
    picks = [currencyPick(Object.keys(CURRENCIES), curs[0])];
  } else if (curs.length > 1) {
    picks = [currencyPick(curs)];
  } else {
    sign = curSign(curs[0]);
  }
  const res = await ask({ title, fields: moveFields(sign), date: dayKey(), picks });
  if (!res) return;
  const [amount, note, day, picked] = res;
  const target = id ? { acc: id, cur: picked || curs[0] } : walletOf(picked);
  const move = withCur({ id: newId(), k, acc: target.acc, a: parseAmount(amount), t: dayMoment(day), n: note }, target.cur);
  // Пополнил в новой валюте — она остаётся в балансе, даже когда в ней снова будет 0
  const fresh = id && !curs.includes(target.cur);
  if (fresh) {
    const acc = findAccount(id);
    acc.curs = [...(acc.curs || []), target.cur];
  }
  await saveMove(move, fresh);
}

// Сколько на самом деле: 0 — тоже правильный ответ
function exactAmount(text) {
  return text.trim() === '0' ? 0 : parseAmount(text);
}

function checkExact(text) {
  return text.trim() === '0' || parseAmount(text) ? null : t('Введите сумму, например 250 или 0');
}

// Точная сумма. На балансе с несколькими валютами сначала — в какой
async function askExact(acc, curs) {
  let cur = curs[0];
  if (curs.length > 1) {
    cur = await choose({
      title: t('Валюта'),
      options: curs.map((c) => ({ key: c, label: `${t(CURRENCIES[c].name)} — ${formatMoney(balanceOf(acc.id, c), c)}` })),
    });
    if (!cur) return;
  }
  const now = balanceOf(acc.id, cur);
  const res = await ask({
    title: t('Сколько на самом деле'),
    fields: [{ value: amountText(Math.max(now, 0)), placeholder: t('Сумма, {0}', curSign(cur)), max: 14, inputmode: 'decimal', check: checkExact }],
  });
  if (!res) return;
  const delta = exactAmount(res[0]) - now;
  if (delta) await saveMove(withCur({ id: newId(), k: 'fix', acc: acc.id, a: delta, t: Date.now(), n: '' }, cur));
}

// Ещё одна валюта в балансе: какая и сколько в ней сейчас
async function addCurrency(acc, missing) {
  const res = await ask({
    title: t('Добавить валюту'),
    fields: [{ placeholder: t('Сколько там сейчас — необязательно'), max: 14, inputmode: 'decimal', optional: true, check: checkAmount }],
    picks: [currencyPick(missing)],
  });
  if (!res) return;
  const [startText, cur] = res;
  const start = parseAmount(startText);
  flash = 'total';
  await commit(async () => {
    acc.curs = [...(acc.curs || []), cur];
    await accounts.save();
    if (!start) return;
    moves.items.push(withCur({ id: newId(), k: 'start', acc: acc.id, a: start, t: Date.now(), n: '' }, cur));
    await moves.save();
  });
}

// Убрать валюту из баланса — только пустую: деньги из неё сначала переводят или снимают
async function dropCurrency(acc, extra) {
  const cur = await choose({
    title: t('Убрать валюту'),
    options: extra.map((c) => ({ key: c, label: `${t(CURRENCIES[c].name)} — ${formatMoney(balanceOf(acc.id, c), c)}` })),
  });
  if (!cur) return;
  const left = balanceOf(acc.id, cur);
  if (left !== 0) {
    toast(t('Сначала переведи или сними {0}', formatMoney(left, cur)));
    return;
  }
  flash = 'total';
  await commit(() => {
    acc.curs = (acc.curs || []).filter((c) => c !== cur);
    if (!acc.curs.length) delete acc.curs;
    return accounts.save();
  });
}

Object.assign(actions, {
  // Лента балансов: блок под ней меняется целиком, лента не прыгает к началу
  'set-account': ({ key }, el) => {
    const route = currentRoute();
    const id = key === 'all' ? null : key;
    if ((route.acc || null) === id) return;
    route.acc = id;
    route.page = 0;
    const chips = el.closest('.chips');
    chips.querySelectorAll('.chip').forEach((chip) => chip.classList.toggle('active', chip === el));
    centerChip(chips, true);
    swapContent(el.closest('.screen-inner').querySelector('.account-box'), accountBlockHtml(route));
    softHaptic();
  },

  // Новый баланс: название своё, сумма — сколько там уже есть, валюта — гривна или другая
  'new-account': async () => {
    const res = await ask({
      title: t('Новый баланс'),
      fields: [
        { placeholder: t('Название'), max: ACC_NAME_MAX },
        { placeholder: t('Сколько там сейчас — необязательно'), max: 14, inputmode: 'decimal', optional: true, check: checkAmount },
      ],
      picks: [currencyPick()],
    });
    if (!res) return;
    const [name, startText, cur] = res;
    const acc = { id: newId(), name, at: Date.now() };
    if (cur !== 'UAH') acc.cur = cur;
    const start = parseAmount(startText);
    const route = currentRoute();
    route.acc = acc.id;
    route.page = 0;
    flash = 'total';
    await commit(async () => {
      accounts.items.push(acc);
      await accounts.save();
      if (!start) return;
      moves.items.push({ id: newId(), k: 'start', acc: acc.id, a: start, t: acc.at, n: '' });
      await moves.save();
    });
  },

  'bal-add': () => askMove('in', t('Пополнить')),
  'bal-take': () => askMove('out', t('Снять')),

  // Перевод между парами «баланс + валюта»: другой баланс или другая валюта того же
  'bal-transfer': async () => {
    const all = wallets();
    const id = currentRoute().acc;
    const from = all.find((w) => w.acc === id) || all[0];
    const to = all.find((w) => w.acc !== from.acc) || all.find((w) => w.key !== from.key);
    const res = await ask({
      title: t('Перевод'),
      fields: moveFields(oneCurrencySign()),
      picks: [walletPick(t('Откуда'), from.key), walletPick(t('Куда'), to.key)],
    });
    if (!res) return;
    const [amount, note, sourceKey, targetKey] = res;
    if (sourceKey === targetKey) {
      toast(t('Выбери разные балансы'));
      return;
    }
    const source = walletOf(sourceKey);
    const target = walletOf(targetKey);
    const move = { id: newId(), k: 'move', acc: source.acc, to: target.acc, a: parseAmount(amount), t: Date.now(), n: note };
    if (source.cur !== accCur(source.acc)) move.c = source.cur;
    if (target.cur !== accCur(target.acc)) move.c2 = target.cur;
    // Валюты разные — это обмен: спрашиваем, сколько пришло
    if (source.cur !== target.cur) {
      const got = await ask({
        title: t('Обмен'),
        fields: [{
          placeholder: t('Сколько пришло на «{0}», {1}', findAccount(target.acc).name, curSign(target.cur)),
          max: 14,
          inputmode: 'decimal',
          check: checkAmount,
        }],
      });
      if (!got) return;
      move.a2 = parseAmount(got[0]);
    }
    await saveMove(move);
  },

  // Меню баланса: точная сумма, валюты, название, удаление
  'acc-menu': async () => {
    const route = currentRoute();
    const acc = findAccount(route.acc);
    const curs = accCurrencies(acc.id);
    const missing = Object.keys(CURRENCIES).filter((cur) => !curs.includes(cur));
    const picked = await choose({
      title: acc.name,
      options: [
        { key: 'exact', label: t('Указать точную сумму') },
        ...(missing.length ? [{ key: 'add-cur', label: t('Добавить валюту') }] : []),
        ...(curs.length > 1 ? [{ key: 'drop-cur', label: t('Убрать валюту') }] : []),
        { key: 'rename', label: t('Переименовать') },
        { key: 'delete', label: t('Удалить баланс'), danger: true },
      ],
    });
    if (picked === 'exact') {
      await askExact(acc, curs);
    } else if (picked === 'add-cur') {
      await addCurrency(acc, missing);
    } else if (picked === 'drop-cur') {
      await dropCurrency(acc, curs.slice(1));
    } else if (picked === 'rename') {
      const res = await ask({ title: t('Переименовать'), fields: [{ value: acc.name, max: ACC_NAME_MAX }] });
      if (!res || res[0] === acc.name) return;
      await commit(() => {
        acc.name = res[0];
        return accounts.save();
      });
    } else if (picked === 'delete') {
      const question = `${t('Удалить баланс «{0}»?', acc.name)}\n${t('История его операций удалится, а расходы останутся.')}`;
      if (!(await confirmDialog(question))) return;
      route.acc = null;
      route.page = 0;
      await commit(() => deleteAccountData(acc.id));
    }
  },
});
