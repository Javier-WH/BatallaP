/**
 * BDV verification — simultaneous requests share one bank read.
 * Puppeteer is replaced by a scripted fake page that dispatches on the source
 * of each evaluate() callback; it counts how many times the movements dialog
 * is opened (= bank reads).
 */
const mockState = { opens: 0 };

const ROWS: string[][] = [
  ['Fecha', 'Referencia', 'Descripción', 'Débito / Crédito', 'Monto', 'Saldo'],
  ['05-11-2026 23:14', '0429658081460', 'ABONO RECIBIDO OTR BCOS', 'CREDITO', '2.000,00 Bs.', '4.010,21 Bs.'],
  ['05-11-2026 11:21', '059139308201', 'TRASPASO OTRAS CTAS BDV EN LINEA', 'CREDITO', '5.000,00 Bs.', '6.044,01 Bs.'],
  ['05-11-2026 10:00', '059130099332', 'TRASPASO OTRAS CTAS BDV EN LINEA', 'DEBITO', '-300,00 Bs.', '1.044,01 Bs.'],
];

function fakePage() {
  return {
    setDefaultTimeout: jest.fn(),
    setViewport: jest.fn().mockResolvedValue(undefined),
    setUserAgent: jest.fn().mockResolvedValue(undefined),
    goto: jest.fn().mockResolvedValue(undefined),
    reload: jest.fn().mockResolvedValue(undefined),
    $: jest.fn().mockResolvedValue(null),
    evaluate: jest.fn(async (fn: (...a: unknown[]) => unknown) => {
      const src = fn.toString();
      if (src.includes('usuario')) return false;                       // isLoginPage
      if (src.includes('vencer')) return false;                        // session-expiry warning
      if (src.includes('activa')) return false;                        // "sesión activa" snackbar
      if (src.includes('consolidada')) return true;                    // landed on posición consolidada
      if (src.includes("setAttribute('data-bdv-target'") || src.includes('setAttribute("data-bdv-target"')) return 1;
      if (src.includes('data-bdv-target="1"')) { mockState.opens++; return true; } // open movements dialog
      if (src.includes("'closed'") || src.includes('"closed"')) return 'rows';      // table loaded
      if (src.includes('mat-cell')) return ROWS;                       // table rows
      if (src.includes('siguiente')) return false;                     // no next page
      return null;                                                     // button clicks
    }),
  };
}

type VerifyFn = typeof import('@/services/bdvVerificationService').verifyBdvPayment;
let verifyBdvPayment: VerifyFn;

const creds = { user: 'u', pass: 'p' };
const today = '2026-11-05';
const input = (last4: string) => ({ last4, cedula: '', date: today });

describe('BDV verification batching', () => {
  beforeAll(() => {
    // The shared test setup may load modules first, so register the fake
    // browser and (re)load the service in an isolated module registry.
    jest.isolateModules(() => {
      jest.doMock('puppeteer', () => ({
        __esModule: true,
        default: {
          launch: jest.fn(async () => ({ newPage: async () => fakePage(), close: jest.fn().mockResolvedValue(undefined) })),
        },
      }));
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      verifyBdvPayment = require('@/services/bdvVerificationService').verifyBdvPayment;
    });
  });

  beforeEach(() => { mockState.opens = 0; });

  it('simultaneous requests are answered from ONE bank read', async () => {
    const results = await Promise.all([
      verifyBdvPayment(input('1460'), 101, creds, 'corriente'),
      verifyBdvPayment(input('8201'), 101, creds, 'corriente'),
      verifyBdvPayment(input('1460'), 101, creds, 'corriente'),
    ]);
    expect(results.map(r => r.found)).toEqual([true, true, true]);
    expect(results[0].movement?.reference).toBe('0429658081460');
    expect(results[1].movement?.reference).toBe('059139308201');
    expect(mockState.opens).toBe(1);
  }, 60000);

  it('a request arriving while another runs does not trigger one read per client', async () => {
    const first = verifyBdvPayment(input('1460'), 102, creds, 'corriente');
    await new Promise(r => setTimeout(r, 100)); // first job is now running
    const late = await Promise.all([
      verifyBdvPayment(input('9999'), 102, creds, 'corriente'),
      verifyBdvPayment(input('8888'), 102, creds, 'corriente'),
    ]);
    expect((await first).found).toBe(true);
    expect(late.map(r => r.found)).toEqual([false, false]);
    // 1 read for the first + at most 2 passes shared by both late requests (naive: 5).
    expect(mockState.opens).toBeLessThanOrEqual(3);
  }, 90000);

  it('a not-found message never lists other people\'s references', async () => {
    const r = await verifyBdvPayment(input('7777'), 103, creds, 'corriente');
    expect(r.found).toBe(false);
    expect(r.message).toMatch(/Se revisaron \d+ movimientos/);
    for (const row of ROWS.slice(1)) expect(r.message).not.toContain(row[1]);
  }, 60000);

  it('a debit with the same reference is not accepted as an incoming payment', async () => {
    const r = await verifyBdvPayment(input('9332'), 104, creds, 'corriente');
    expect(r.found).toBe(false);
    expect(r.message).toMatch(/débito/);
  }, 60000);
});
