'use strict';

// Страница «Баланс» в «Финансах»: свои балансы, пополнение, снятие, переводы, история операций

// ---------- Данные ----------
// accounts.items: [{id, name, at, cur}] — балансы, пачками в ключах acc_0, acc_1, …
//   cur — валюта (USD, EUR, PLN); нет — гривна. Все суммы баланса — в его валюте
// moves.items: [{id, k, acc, to, a, a2, t, n}] — операции, пачками в ключах mov_0, mov_1, …
//   k — вид: start (начальная сумма), in (пополнение), out (снятие), move (перевод acc → to),
//   fix (поправка до точной суммы, a со знаком); a — копейки, t — когда, n — комментарий;
//   a2 — сколько пришло на to, если валюты разные (обмен)
// Сумма нигде не хранится: баланс — это его операции минус расходы, списанные с него (e.b),
// и плюс-минус возвраты долгов через него (p.b, debts.js). Поэтому изменённый или удалённый
// расход или возврат сразу отражается на балансе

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

// Валюта баланса; у старых и гривневых она не записана
function accCur(id) {
  const acc = findAccount(id);
  return (acc && acc.cur) || 'UAH';
}

function curSign(cur) {
  return CURRENCIES[cur].sign;
}

// Расходы и возвраты долгов в гривнах — списывать их можно только с гривневых балансов
function uahAccounts() {
  return accounts.items.filter((acc) => accCur(acc.id) === 'UAH');
}

// Все балансы в одной валюте — тогда в окне ввода можно сразу написать её знак
function oneCurrency() {
  return new Set(accounts.items.map((acc) => accCur(acc.id))).size <= 1;
}

// На сколько операция меняет этот баланс. При обмене на баланс to приходит a2 в его валюте
function moveDelta(m, id) {
  if (m.k === 'move') return m.to === id ? (m.a2 || m.a) : m.acc === id ? -m.a : 0;
  if (m.acc !== id) return 0;
  return m.k === 'out' ? -m.a : m.a;
}

function balanceOf(id) {
  const moved = moves.items.reduce((total, m) => total + moveDelta(m, id), 0);
  const repaid = debtPays(id).reduce((total, { debt, pay }) => total + payDelta(debt, pay), 0);
  return moved - sum(expenses.items.filter((e) => e.b === id)) + repaid;
}

// Сумма всех балансов в одной валюте (по умолчанию — в гривнах)
function totalBalance(cur = 'UAH') {
  return accounts.items.filter((acc) => accCur(acc.id) === cur).reduce((total, acc) => total + balanceOf(acc.id), 0);
}

// Другие валюты, в которых есть балансы: [{ cur, kop }] — в порядке доллар, евро, злотый
function otherTotals() {
  return Object.keys(CURRENCIES)
    .filter((cur) => cur !== 'UAH' && accounts.items.some((acc) => accCur(acc.id) === cur))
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

// Строка выбора баланса в окне ввода. none — подпись пункта «без баланса», если он нужен;
// uah — только гривневые балансы. У балансов в другой валюте рядом с названием её знак
function accountPick(title, value, none, uah = false) {
  const list = uah ? uahAccounts() : accounts.items;
  const options = list.map((acc) => ({
    key: acc.id,
    label: accCur(acc.id) === 'UAH' ? acc.name : `${acc.name} · ${curSign(accCur(acc.id))}`,
  }));
  if (none) options.push({ key: 'none', label: none });
  return { title, value: options.some((o) => o.key === value) ? value : options[0].key, options };
}

// Строка выбора валюты для нового баланса
function currencyPick() {
  const options = Object.entries(CURRENCIES).map(([key, c]) => ({ key, label: `${t(c.name)} · ${c.sign}` }));
  return { title: t('Валюта'), value: 'UAH', options };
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
// Переводы с другими балансами превращаются у них в пополнение и снятие — их суммы не меняются
async function deleteAccountData(id) {
  moves.items = moves.items.filter((m) => m.acc === id ? m.k === 'move' : true).map((m) => {
    if (m.k !== 'move' || (m.acc !== id && m.to !== id)) return m;
    const other = m.acc === id ? m.to : m.acc;
    return { id: m.id, k: m.acc === id ? 'in' : 'out', acc: other, a: m.acc === id ? (m.a2 || m.a) : m.a, t: m.t, n: m.n };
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
  const total = acc ? formatMoney(balanceOf(acc.id), accCur(acc.id)) : formatMoney(totalBalance());
  // На общем балансе гривны крупно, а другие валюты — столбиком справа, помельче
  const others = acc ? [] : otherTotals();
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

// Пополнить, Снять и — если есть между чем — Перевод
function balanceActionsHtml() {
  if (!accounts.items.length) return '';
  const button = (act, path, label) => `
    <button class="btn quick-btn" data-act="${act}">${icon(path)}${label}</button>`;
  return `
    <div class="quick-btns bal-actions">
      ${button('bal-add', '<path d="M12 5v14M5 12h14"/>', t('Пополнить'))}
      ${button('bal-take', '<path d="M5 12h14"/>', t('Снять'))}
      ${accounts.items.length > 1 ? button('bal-transfer', '<path d="M4 8h14M14 4l4 4-4 4M20 16H6M10 12l-4 4 4 4"/>', t('Перевод')) : ''}
    </div>`;
}

function moveRowHtml(m, route, n) {
  const acc = route.acc;
  const where = m.k === 'move' ? `${accountName(m.acc)} → ${accountName(m.to)}` : acc ? '' : accountName(m.acc);
  const note = [where, m.n ? esc(m.n) : ''].filter(Boolean).join(' · ');
  const exchange = m.k === 'move' && accCur(m.acc) !== accCur(m.to);
  // Перевод не меняет общий баланс: в общей истории — просто сумма, без знака; обмен — обе суммы
  let amount;
  if (m.k === 'move' && !acc) {
    const sent = formatMoney(m.a, accCur(m.acc));
    amount = exchange ? `${sent} → ${formatMoney(m.a2 || m.a, accCur(m.to))}` : sent;
  } else {
    amount = signedMoney(moveDelta(m, acc || m.acc), accCur(acc || m.acc));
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

function saveMove(move) {
  const route = currentRoute();
  route.page = 0;
  flash = new Set([move.id, 'total']);
  return commit(() => {
    moves.items.push(move);
    return moves.save();
  });
}

// Пополнить или снять. На «Общем балансе» сначала спрашиваем, какой именно
async function askMove(k, title) {
  const id = currentRoute().acc;
  const sign = id || oneCurrency() ? curSign(accCur(id || accounts.items[0].id)) : null;
  const res = await ask({
    title,
    fields: moveFields(sign),
    date: dayKey(),
    picks: id ? [] : [accountPick(t('Баланс'), lastPaidFrom())],
  });
  if (!res) return;
  const [amount, note, day, picked] = res;
  await saveMove({ id: newId(), k, acc: id || picked, a: parseAmount(amount), t: dayMoment(day), n: note });
}

// Сколько на самом деле: 0 — тоже правильный ответ
function exactAmount(text) {
  return text.trim() === '0' ? 0 : parseAmount(text);
}

function checkExact(text) {
  return text.trim() === '0' || parseAmount(text) ? null : t('Введите сумму, например 250 или 0');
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

  'bal-transfer': async () => {
    const from = currentRoute().acc || accounts.items[0].id;
    const to = accounts.items.find((acc) => acc.id !== from).id;
    const res = await ask({
      title: t('Перевод'),
      fields: moveFields(oneCurrency() ? curSign(accCur(from)) : null),
      picks: [accountPick(t('Откуда'), from), accountPick(t('Куда'), to)],
    });
    if (!res) return;
    const [amount, note, source, target] = res;
    if (source === target) {
      toast(t('Выбери разные балансы'));
      return;
    }
    const move = { id: newId(), k: 'move', acc: source, to: target, a: parseAmount(amount), t: Date.now(), n: note };
    // Валюты разные — это обмен: спрашиваем, сколько пришло
    if (accCur(source) !== accCur(target)) {
      const got = await ask({
        title: t('Обмен'),
        fields: [{
          placeholder: t('Сколько пришло на «{0}», {1}', findAccount(target).name, curSign(accCur(target))),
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

  // Меню баланса: точная сумма, название, удаление
  'acc-menu': async () => {
    const route = currentRoute();
    const acc = findAccount(route.acc);
    const picked = await choose({
      title: acc.name,
      options: [
        { key: 'exact', label: t('Указать точную сумму') },
        { key: 'rename', label: t('Переименовать') },
        { key: 'delete', label: t('Удалить баланс'), danger: true },
      ],
    });
    if (picked === 'exact') {
      const now = balanceOf(acc.id);
      const res = await ask({
        title: t('Сколько на самом деле'),
        fields: [{ value: amountText(Math.max(now, 0)), placeholder: t('Сумма, {0}', curSign(accCur(acc.id))), max: 14, inputmode: 'decimal', check: checkExact }],
      });
      if (!res) return;
      const delta = exactAmount(res[0]) - now;
      if (delta) await saveMove({ id: newId(), k: 'fix', acc: acc.id, a: delta, t: Date.now(), n: '' });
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
