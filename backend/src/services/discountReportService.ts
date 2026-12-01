/**
 * discountReportService — how much money each discount rule waives ("dinero perdido en descuentos").
 *
 * Discounts are rules evaluated on read (see discountService), so their money is never stored.
 * Rules of one inscription stack and the total per charge is capped at the charge amount, which
 * makes a rule's own share depend on the others. We therefore attribute sequentially, in creation
 * order: rule k's amount = total waived with rules 1..k minus total waived with rules 1..k-1.
 * The shares of one inscription add up exactly to what the ledger really waives.
 */
import { Op } from 'sequelize';
import { Charge, Inscription, InscriptionDiscount, SchoolPeriod } from '@/models/index';
import { applyDiscountsToCharges, type DiscountRule } from '@/services/discountService';

export type CurrencyAmounts = Record<string, number>;

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Waived money per currency of an inscription's charges under the given rules. */
const totalsFor = (
  charges: Charge[],
  rules: DiscountRule[],
  periodById: Map<number, SchoolPeriod>,
  poolPeriodId: number | undefined,
): CurrencyAmounts => {
  const out: CurrencyAmounts = {};
  const periodIds = [...new Set(charges.map(c => c.schoolPeriodId))];
  for (const pid of periodIds) {
    const group = charges
      .filter(c => c.schoolPeriodId === pid)
      .map(c => ({ id: c.id, type: c.type, month: c.month ?? null, amount: Number(c.amount), currency: c.currency, schoolPeriodId: c.schoolPeriodId }));
    const { charges: annotated } = applyDiscountsToCharges(group, rules, periodById.get(pid) ?? {}, { poolPeriodId });
    for (const a of annotated) out[a.currency ?? ''] = (out[a.currency ?? ''] ?? 0) + a.discountAmount;
  }
  return out;
};

/** Money waived by each of the given discounts, per currency (inactive ones are not applied, so they waive nothing). */
export async function discountSavings(discounts: InscriptionDiscount[]): Promise<Map<number, CurrencyAmounts>> {
  const result = new Map<number, CurrencyAmounts>();
  const inscriptionIds = [...new Set(discounts.map(d => d.inscriptionId))];
  for (const inscriptionId of inscriptionIds) {
    const [charges, ruleRows, inscription] = await Promise.all([
      Charge.findAll({ where: { inscriptionId, active: true, type: { [Op.ne]: 'colaboracion' } }, order: [['id', 'ASC']] }),
      InscriptionDiscount.findAll({ where: { inscriptionId, active: true }, order: [['id', 'ASC']] }),
      Inscription.findByPk(inscriptionId, { attributes: ['id', 'schoolPeriodId'] }),
    ]);
    if (charges.length === 0) continue;
    const periods = await SchoolPeriod.findAll({ where: { id: { [Op.in]: [...new Set(charges.map(c => c.schoolPeriodId))] } } });
    const periodById = new Map(periods.map(p => [p.id, p]));
    const rules: DiscountRule[] = ruleRows.map(d => ({
      id: d.id, kind: d.kind, value: Number(d.value), appliesTo: d.appliesTo, currency: d.currency,
      fromMonth: d.fromMonth, toMonth: d.toMonth, active: d.active,
    }));

    let previous: CurrencyAmounts = {};
    for (let k = 0; k < rules.length; k++) {
      const current = totalsFor(charges, rules.slice(0, k + 1), periodById, inscription?.schoolPeriodId);
      const share: CurrencyAmounts = {};
      for (const cur of Object.keys(current)) {
        const diff = round2(current[cur] - (previous[cur] ?? 0));
        if (diff > 0.004) share[cur] = diff;
      }
      result.set(rules[k].id, share);
      previous = current;
    }
  }
  return result;
}
