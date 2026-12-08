/**
 * One-off repair: re-sync every lapso grade of the ACTIVE period after the
 * contribution rule changed (entered grades, NP included, floor at 01 instead
 * of counting as zero). Snapshots are derived data, so recomputing them is safe.
 * Run: npx ts-node src/scripts/resyncActivePeriodTermGrades.ts
 */
import 'dotenv/config';
import sequelize from '../config/database';
import { SchoolPeriod, InscriptionSubject } from '../models/index';
import { TermGradeSyncService } from '../services/termGradeSyncService';

const run = async () => {
  await sequelize.authenticate();
  const active = await SchoolPeriod.findAll({ where: { status: 'activo' }, attributes: ['id', 'name'] });
  if (active.length === 0) {
    console.log('[resync] No active period found — nothing to do');
    return;
  }
  for (const period of active) {
    const subs = await InscriptionSubject.findAll({
      where: { schoolPeriodId: period.id },
      attributes: ['id'],
    });
    console.log(`[resync] Period "${(period as any).name ?? period.id}": ${subs.length} inscription-subjects`);
    let done = 0;
    for (const s of subs) {
      await TermGradeSyncService.syncForInscriptionSubject(s.id);
      done += 1;
      if (done % 200 === 0) console.log(`[resync] ${done}/${subs.length}`);
    }
    console.log(`[resync] Done: ${done} re-synced`);
  }
};

run()
  .then(() => sequelize.close())
  .catch(async (err) => { console.error('[resync] Error:', err); await sequelize.close(); process.exit(1); });
