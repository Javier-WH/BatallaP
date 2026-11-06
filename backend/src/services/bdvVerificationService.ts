/**
 * Payment verification against Banco de Venezuela online banking
 * (bdvenlinea.banvenez.com), natural-person accounts. There is no API, so a
 * headless Puppeteer session logs in, opens "Posición Consolidada" and reads
 * the movements of the configured account from the "Consulta de movimientos"
 * dialog. Everything is read-only: nothing is ever clicked that moves money.
 *
 * ── Why the design looks the way it does ─────────────────────────────────
 * BDV allows ONE session per user. A second login while one is alive is
 * rejected with "Cliente tiene una sesión activa", and the old session only
 * dies after a few minutes on the bank's side (we wait ~45 s per retry). A
 * naive "log in per request" approach would therefore break as soon as two
 * people verify at once, so the service is built around a single warm session:
 *
 *   verifyBdvPayment()   public entry point. Requests for the same connection
 *        │               that arrive while another one is running are grouped
 *        ▼               into a BATCH (see `pending`).
 *   enqueue()            one global FIFO queue: the bank is only ever driven
 *        │               by one job at a time.
 *        ▼
 *   runBatch()           ONE read of the bank answers every request in the
 *        │               batch. Hits are also served from a 60 s snapshot.
 *        ▼
 *   ensureSession()      reuses the connection's logged-in browser, or logs
 *        │               in only if there is none / it expired.
 *        ▼
 *   scrapeAllMovements() opens the account's movements dialog, parses the
 *                        table page by page (newest first) and stops as soon
 *                        as every request in the batch is satisfied.
 *
 * Background keep-alive (startKeepAlive) presses "Extender sesión" so an idle
 * session survives between verifications. Because the session is in process
 * memory, the backend MUST run as a single instance (no PM2 cluster mode).
 * After a restart the bank may still hold the old session for a while, so the
 * first verification can wait for it to expire (login() handles that).
 *
 * ── Limits of the data ───────────────────────────────────────────────────
 * BDV's movements table shows date+time, reference, description, debit/credit
 * and amount — but NOT the payer's cédula nor the issuing bank, so a payment
 * is matched by reference (last digits) + "it is a credit" + date ±1 day.
 * Credentials come from the `bank_connections` table — never from the repo
 * or .env. When the page markup changes, the selectors in this file (Angular
 * Material: `mat-dialog-container`, `mat-icon` "subject", `mat-row`…) are the
 * first suspects; run with BDV_DEBUG=1 to log what is read.
 */
import puppeteer, { Browser, Page } from 'puppeteer';
import type { BankMovement, PaymentCheckInput, PaymentCheckResult } from './bankVerificationService';

const BDV_URL = 'https://bdvenlinea.banvenez.com';
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Direction attached by the BDV table (Débito / Crédito column). */
export type BdvMovement = BankMovement & { direction: 'CREDITO' | 'DEBITO' | null };

// Global FIFO queue: every job that touches the bank (batches AND the
// background keep-alive) goes through here, so the shared browser page is
// never driven by two jobs at once. A failing job must not poison the chain,
// hence the `.catch` on the stored tail.
let queue: Promise<unknown> = Promise.resolve();
const enqueue = <T>(job: () => Promise<T>): Promise<T> => {
  const p = queue.then(job, job);
  queue = p.catch(() => undefined);
  return p;
};

/* ---------------- Session handling (per connection) ---------------- */

/**
 * One warm browser per connection id. user/pass are kept to detect that the
 * connection's credentials were edited (then the session is recreated).
 */
interface Session { browser: Browser; page: Page; user: string; pass: string }
const sessions = new Map<number, Session>();

/** The login screen is up when the Usuario field is visible. */
const isLoginPage = (page: Page): Promise<boolean> =>
  page.evaluate(() =>
    /usuario\s*\*/i.test(document.body.innerText) && !!document.querySelector('input[type=text]')
  ).catch(() => false);

const clickButtonByText = (page: Page, re: RegExp, scopeSelector?: string) =>
  page.evaluate((reSrc, scope) => {
    const root = scope ? document.querySelector(scope) ?? document : document;
    const btn = [...root.querySelectorAll('button')]
      .filter(b => b.offsetWidth || b.offsetHeight)
      .find(b => new RegExp(reSrc, 'i').test(b.innerText || ''));
    if (btn) { btn.click(); return btn.innerText.trim(); }
    return null;
  }, re.source, scopeSelector ?? null);

/** Dismiss the "Tu sesión está por vencer" warning so the session stays alive. */
async function keepSessionAlive(page: Page): Promise<void> {
  const warn = await page.evaluate(() => /sesi[oó]n\s+est[aá]\s+por\s+vencer/i.test(document.body.innerText)).catch(() => false);
  if (warn) await clickButtonByText(page, /extender sesi[oó]n/);
}

/**
 * One login attempt. BDV logs in in two steps: the user id goes in the page
 * form ("Entrar"), then the password is asked in a modal ("Continuar") — the
 * buttons are matched by text and the password button is scoped to the modal
 * because the page behind it also has an "Entrar". If a session is still
 * valid, navigating straight to posición consolidada is enough and we return
 * without typing anything.
 */
async function loginOnce(page: Page, creds: { user: string; pass: string }): Promise<void> {
  await page.goto(`${BDV_URL}/main/posicionconsolidada`, { waitUntil: 'domcontentloaded' });
  await wait(2500);
  if (!(await isLoginPage(page))) return; // session still valid
  const userField = await page.$('input[type=text]');
  if (!userField) throw new Error('la página de login de BDV no cargó el campo de usuario');
  await userField.click({ clickCount: 3 });
  await userField.type(creds.user, { delay: 30 });
  await page.evaluate(() => {
    [...document.querySelectorAll('button')].find(b => /entrar/i.test(b.innerText || ''))?.click();
  });
  await wait(3500);
  const pw = await page.$('mat-dialog-container input[type=password], .cdk-overlay-pane input[type=password], input[type=password]');
  if (!pw) throw new Error('BDV no mostró el diálogo de contraseña');
  await pw.click();
  await pw.type(creds.pass, { delay: 30 });
  await wait(400);
  await clickButtonByText(page, /continuar/, 'mat-dialog-container')
    .then(r => r ?? clickButtonByText(page, /continuar/));
  await wait(6000);
}

/**
 * Log in, handling the bank's single-session rule. "Sesión activa" is only a
 * snackbar: clicking "Aceptar" does NOT take the session over, it merely
 * dismisses the message, and the old server-side session keeps blocking us
 * until it expires. So we wait and retry (up to 8 × 45 s) instead of looping
 * quickly. This path is expected only after a backend restart or when someone
 * is logged in to the same bank user outside the system.
 */
async function login(page: Page, creds: { user: string; pass: string }): Promise<void> {
  // "Sesión activa" cannot be taken over instantly — accept the snackbar and
  // wait for the previous server-side session to die before retrying (~45s
  // per attempt, like the interactive probe that succeeded).
  for (let attempt = 0; attempt < 8; attempt++) {
    await loginOnce(page, creds);
    const active = await page.evaluate(() => /sesi[oó]n\s+activa/i.test(document.body.innerText)).catch(() => false);
    if (!active) break;
    if (process.env.BDV_DEBUG) console.log('[bdv] sesión activa — waiting for old session to die');
    await clickButtonByText(page, /aceptar/); // acknowledge → asks the bank to kill the old session
    await wait(45000);
  }
  // Give the SPA a moment to land on posición consolidada.
  for (let i = 0; i < 4; i++) {
    if (await page.evaluate(() => /posici[oó]n\s+consolidada/i.test(document.body.innerText)).catch(() => false)) return;
    await wait(3000);
    const active = await page.evaluate(() => /sesi[oó]n\s+activa/i.test(document.body.innerText)).catch(() => false);
    if (active) await clickButtonByText(page, /aceptar/);
  }
  if (await isLoginPage(page)) throw new Error('BDV no completó el inicio de sesión');
}

async function closeSession(connectionId: number) {
  const s = sessions.get(connectionId);
  sessions.delete(connectionId);
  if (s) await s.browser.close().catch(() => {});
}

/**
 * Returns a live logged-in page for the connection, creating it on first use.
 * A session whose page no longer responds (browser crashed) is discarded and
 * rebuilt; a session whose BANK-side login expired is detected later (login
 * screen visible) by scrapeAllMovements / the keep-alive.
 */
async function ensureSession(connectionId: number, creds: { user: string; pass: string }): Promise<Page> {
  const s = sessions.get(connectionId);
  if (s) {
    // Credentials belong to one connection; if they were edited, start fresh.
    if (s.user !== creds.user || s.pass !== creds.pass) {
      await closeSession(connectionId);
    } else {
      try {
        await s.page.evaluate(() => 1);
        return s.page;
      } catch {
        await closeSession(connectionId);
      }
    }
  }
  const browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--window-size=1280,900'],
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(45000);
  await page.setViewport({ width: 1280, height: 900 });
  await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36');
  sessions.set(connectionId, { browser, page, user: creds.user, pass: creds.pass });
  startKeepAlive();
  await login(page, creds);
  return page;
}

/* ---------------- Background keep-alive ---------------- */

const KEEPALIVE_MS = 30_000;
let keepAliveTimer: NodeJS.Timeout | null = null;

/**
 * Presses "Extender sesión" whenever the bank warns the session is about to
 * expire, so an idle-but-warm session survives between verifications. Runs
 * through the same queue as verifications, so it never touches the page
 * mid-scrape. A session found on the login screen already expired: drop it
 * (no background login) so the next verification starts clean without a
 * live "sesión activa" conflict.
 */
function startKeepAlive() {
  if (keepAliveTimer) return;
  keepAliveTimer = setInterval(() => {
    if (sessions.size === 0) return;
    void enqueue(async () => {
      for (const [id, s] of [...sessions.entries()]) {
        try {
          if (await isLoginPage(s.page)) await closeSession(id);
          else await keepSessionAlive(s.page);
        } catch {
          await closeSession(id);
        }
      }
    });
  }, KEEPALIVE_MS);
  keepAliveTimer.unref();
}

/* ---------------- Movements scraping ---------------- */

/** Venezuelan number format: "-4.033,80 Bs." (dot = thousands, comma = decimals). */
const VE_AMOUNT = /(-?\d{1,3}(?:\.\d{3})*,\d{2})\s*Bs/i;

/**
 * Turns one table row into a movement. Returns null for the header row and
 * anything that does not start with a dd-mm-yyyy date. Column order is fixed
 * by the bank: Fecha (with hh:mm) | Referencia | Descripción | Débito/Crédito
 * | Monto | Saldo. Amounts are negative for debits.
 */
function parseBdvRow(cells: string[]): BdvMovement | null {
  if (cells.length < 5) return null;
  const [fecha, referencia, descripcion, dc, monto] = cells.map(c => c.trim());
  const dm = fecha.match(/(\d{2})-(\d{2})-(\d{4})(?:\s+(\d{2}:\d{2}))?/);
  if (!dm) return null;
  const am = monto.match(VE_AMOUNT);
  return {
    raw: cells.join(' '),
    description: descripcion,
    reference: referencia || null,
    cedula: null,     // BDV's movement table does not show payer ID
    bankCode: null,   // nor the issuing bank code
    amount: am ? Number(am[1].replace(/\./g, '').replace(',', '.')) : null,
    date: `${dm[3]}-${dm[2]}-${dm[1]}`,
    time: dm[4] ?? null,
    direction: /CREDITO/i.test(dc) ? 'CREDITO' : /DEBITO/i.test(dc) ? 'DEBITO' : null,
  };
}

/**
 * Opens the "Consulta de movimientos" dialog for the configured account
 * (or every account row when kind is null) and collects movements page by
 * page (10 per page, "Siguiente" until the end, hard cap of 12 pages).
 *
 * `shouldStop` is called after each page with that page's rows so the caller
 * can stop early: the table is newest-first, so a payment made today is on
 * page 1 and there is no reason to read the whole history.
 *
 * The account is chosen on the "Posición Consolidada" page: each account row
 * has a "subject" (☰) icon that opens its dialog.
 */
async function scrapeAllMovements(
  page: Page,
  creds: { user: string; pass: string },
  kind: 'ahorro' | 'corriente' | null,
  shouldStop: (pageMovements: BdvMovement[]) => boolean = () => false,
): Promise<BdvMovement[]> {
  if (await isLoginPage(page)) await login(page, creds);
  await keepSessionAlive(page);

  // Account rows (each with a 'subject' movements icon). When the connection
  // names a kind, keep only rows whose description mentions it
  // (e.g. "CUENTA CORRIENTE", "CUENTA DE AHORRO BDV").
  const rowMatcher = kind ? new RegExp(kind === 'corriente' ? 'corriente' : 'ahorro', 'i') : null;
  const accountRows = await page.evaluate((matcherSrc) => {
    const rows = [...document.querySelectorAll('tr')]
      .filter(tr => [...tr.querySelectorAll('mat-icon')].some(i => (i as HTMLElement).innerText.trim() === 'subject'));
    const matched = matcherSrc
      ? rows.filter(tr => new RegExp(matcherSrc, 'i').test(tr.innerText || ''))
      : rows;
    // Mark the targets with a transient attribute so the click step can
    // find the exact same rows regardless of DOM rebuilds.
    matched.forEach(tr => tr.setAttribute('data-bdv-target', '1'));
    return matched.length;
  }, rowMatcher?.source ?? null);
  if (!accountRows) throw new Error(kind ? `no se encontró la cuenta ${kind} en la posición consolidada` : 'no se encontraron cuentas en la posición consolidada');

  const out: BdvMovement[] = [];
  for (let acc = 0; acc < accountRows; acc++) {
    // (Re)open the dialog for this account — the DOM is rebuilt between opens.
    const clicked = await page.evaluate((idx) => {
      const rows = [...document.querySelectorAll('tr[data-bdv-target="1"]')];
      const ic = rows[idx] && [...rows[idx].querySelectorAll('mat-icon')].find(i => (i as HTMLElement).innerText.trim() === 'subject');
      if (ic) { (ic as HTMLElement).click(); return true; }
      return false;
    }, acc);
    if (!clicked) continue;
    if (process.env.BDV_DEBUG) console.log('[bdv] opened dialog for account row', acc);

    // The table lazy-loads and shows "0 de 0" WHILE loading (~10 s observed),
    // so "empty" is not a final answer by itself. Wait until data rows exist,
    // the paginator reports results ("1 - 10 de 100"), or emptiness persists
    // ~15 s — only then accept it as truly empty. (Accepting the first "0 de 0"
    // made the service report real payments as not found.)
    let emptyStreak = 0;
    for (let i = 0; i < 40; i++) {
      const state = await page.evaluate(() => {
        const dlg = document.querySelector('mat-dialog-container, [role=dialog]');
        if (!dlg) return 'closed';
        const rows = [...dlg.querySelectorAll('tr, mat-row, [role=row]')].length;
        if (rows > 1) return 'rows';
        if (/\d+\s*-\s*\d+\s*de\s*\d+/i.test((dlg as HTMLElement).innerText)) return 'paginated';
        return /0 de 0/i.test((dlg as HTMLElement).innerText) ? 'empty' : 'loading';
      });
      if (state === 'rows' || state === 'paginated') break;
      emptyStreak = state === 'empty' ? emptyStreak + 1 : 0;
      if (emptyStreak >= 15) break;
      await wait(1000);
    }
    await wait(500);

    for (let pageNo = 0; pageNo < 12; pageNo++) {
      const rows = await page.evaluate(() => {
        const dlg = document.querySelector('mat-dialog-container, [role=dialog]');
        if (!dlg) return [] as string[][];
        return [...dlg.querySelectorAll('tr, mat-row, [role=row]')].map(tr =>
          [...tr.querySelectorAll('td,th,mat-cell,mat-header-cell')].map(c => (c as HTMLElement).innerText.trim())
        ).filter(r => r.some(Boolean));
      });
      const pageMovements = rows.map(parseBdvRow).filter((m): m is BdvMovement => !!m);
      out.push(...pageMovements);
      if (process.env.BDV_DEBUG) console.log(`[bdv] page ${pageNo + 1}: ${pageMovements.length} rows, first=${pageMovements[0]?.date} ${pageMovements[0]?.reference}`);
      // Movements are newest-first: stop as soon as the caller is satisfied
      // (found, or the page already reaches older than the wanted date).
      if (shouldStop(pageMovements)) break;
      // Next page — stops when "Siguiente" is disabled or missing.
      const next = await page.evaluate(() => {
        const dlg = document.querySelector('mat-dialog-container, [role=dialog]');
        if (!dlg) return false;
        const btn = [...dlg.querySelectorAll('button')].find(b =>
          /siguiente/i.test(b.getAttribute('aria-label') || b.innerText || ''));
        if (!btn || btn.disabled || btn.getAttribute('aria-disabled') === 'true') return false;
        btn.click();
        return true;
      });
      if (!next) break;
      await wait(2500);
    }

    // Close the dialog (Regresar or the X) before opening the next account.
    await clickButtonByText(page, /regresar/i, 'mat-dialog-container')
      .then(r => r ?? clickButtonByText(page, /close dialog|cerrar/i));
    await wait(1200);
  }
  return out;
}

/* ---------------- Verification (batched) ---------------- */

const DAY_MS = 86400000;
const SNAPSHOT_TTL_MS = 60_000;

interface Waiter { input: PaymentCheckInput; resolve: (r: PaymentCheckResult) => void }
interface Batch { connectionId: number; creds: { user: string; pass: string }; kind: 'ahorro' | 'corriente' | null; waiters: Waiter[] }

/** Requests waiting for their turn, grouped per connection+account: one bank read serves the whole group. */
const pending = new Map<string, Batch>();
/** Last read per connection+account. Credits never disappear, so it only answers hits. */
const snapshots = new Map<string, { at: number; pool: BdvMovement[] }>();

/**
 * BDV's table has no payer cédula or issuing-bank code: match on the transfer
 * reference + credit direction + date (±1 day: the payer's bank posting date
 * can differ from the receiving bank's by cutoff/timezone). The bank stores
 * the full reference; payers report its last digits.
 */
function makeMatcher(input: PaymentCheckInput) {
  const last4 = input.last4.replace(/\D/g, '');
  const wantDate = input.date || null;
  const dateOk = (rowDate: string | null) =>
    !rowDate || !wantDate || rowDate === wantDate
    || Math.abs(new Date(rowDate).getTime() - new Date(wantDate).getTime()) <= DAY_MS;
  return {
    last4,
    matches: (m: BdvMovement) => (m.reference?.endsWith(last4) ?? false) && m.direction === 'CREDITO' && dateOk(m.date),
    /** Newest-first table: a page older than the wanted date minus tolerance can't hold the payment. */
    reachedOlder: (pageRows: BdvMovement[]) => {
      const oldest = pageRows[pageRows.length - 1]?.date;
      return !!(wantDate && oldest && new Date(oldest).getTime() < new Date(wantDate).getTime() - DAY_MS);
    },
  };
}

const foundResult = (movement: BdvMovement): PaymentCheckResult => ({
  found: true,
  movement,
  message: 'Encontrado en BDV en línea (este banco no muestra cédula ni banco emisor en la tabla de movimientos).',
});

function notFoundResult(input: PaymentCheckInput, pool: BdvMovement[], lastError: string | null): PaymentCheckResult {
  if (lastError && pool.length === 0) return { found: false, message: `No se pudo consultar BDV en línea: ${lastError}` };
  const { last4 } = makeMatcher(input);
  const byRef = pool.find(m => m.reference?.endsWith(last4));
  if (byRef && byRef.direction !== 'CREDITO') {
    return { found: false, message: 'Hay un movimiento con esa referencia, pero es un débito (salida de dinero), no un abono.' };
  }
  if (byRef) return { found: false, message: 'Hay un abono con esa referencia, pero la fecha no coincide (±1 día).' };
  // Diagnostic without exposing other people's movements: how much was read,
  // so an empty read (bank slow / table not loaded) differs from "not there".
  if (pool.length === 0) {
    return { found: false, message: 'No se pudo leer ningún movimiento (la tabla del banco no cargó a tiempo); intente de nuevo.' };
  }
  const credits = pool.filter(m => m.direction === 'CREDITO').length;
  return { found: false, message: `No aparece en BDV en línea. Se revisaron ${pool.length} movimientos (${credits} abonos), del ${pool[pool.length - 1]?.date} al ${pool[0]?.date}.` };
}

/** Serves every waiter of a batch from ONE bank session read (two passes: second one after a reload). */
async function runBatch(key: string): Promise<void> {
  const batch = pending.get(key);
  pending.delete(key); // requests arriving from now on form the next batch
  if (!batch) return;
  let remaining = batch.waiters;

  // Credits never vanish: answer from a fresh snapshot when the payment is already in it.
  const snap = snapshots.get(key);
  if (snap && Date.now() - snap.at < SNAPSHOT_TTL_MS) {
    remaining = remaining.filter(w => {
      const hit = snap.pool.find(makeMatcher(w.input).matches);
      if (hit) w.resolve(foundResult(hit));
      return !hit;
    });
  }
  if (remaining.length === 0) return;

  try {
    const page = await ensureSession(batch.connectionId, batch.creds);
    let pool: BdvMovement[] = [];
    let lastError: string | null = null;
    for (let pass = 0; pass < 2 && remaining.length > 0; pass++) {
      try {
        const matchers = remaining.map(w => makeMatcher(w.input));
        const seen: BdvMovement[] = [];
        // Keep paging until every waiter is matched or already covered by date.
        const shouldStop = (pageRows: BdvMovement[]) => {
          seen.push(...pageRows);
          return matchers.every(m => seen.some(m.matches) || m.reachedOlder(pageRows));
        };
        pool = await scrapeAllMovements(page, batch.creds, batch.kind, shouldStop);
        snapshots.set(key, { at: Date.now(), pool });
        if (process.env.BDV_DEBUG) console.log(`[bdv] batch of ${remaining.length}: pool ${pool.length}`);
        remaining = remaining.filter(w => {
          const hit = pool.find(makeMatcher(w.input).matches);
          if (hit) w.resolve(foundResult(hit));
          return !hit;
        });
      } catch (e: any) {
        lastError = e.message;
        if (await isLoginPage(page).catch(() => false)) await login(page, batch.creds).catch(() => {});
      }
      if (remaining.length > 0 && pass === 0) {
        await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
        await wait(2500);
      }
    }
    for (const w of remaining) w.resolve(notFoundResult(w.input, pool, lastError));
  } catch (e: any) {
    for (const w of remaining) w.resolve({ found: false, message: `No se pudo consultar BDV en línea: ${e.message}` });
  }
}

/**
 * Requests that arrive while another verification is running join the next
 * batch for the same connection: a single read of the bank answers them all,
 * so N simultaneous clients cost one read instead of N.
 */
export const verifyBdvPayment = (
  input: PaymentCheckInput,
  connectionId: number,
  creds: { user: string; pass: string },
  accountKind: 'ahorro' | 'corriente' | null = null,
): Promise<PaymentCheckResult> =>
  new Promise(resolve => {
    const key = `${connectionId}:${accountKind ?? 'all'}`;
    let batch = pending.get(key);
    if (!batch) {
      batch = { connectionId, creds, kind: accountKind, waiters: [] };
      pending.set(key, batch);
      void enqueue(() => runBatch(key));
    }
    batch.waiters.push({ input, resolve });
  });
