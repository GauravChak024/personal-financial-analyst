// Mutual-fund lots and their tax class, rebuilt from every imported statement.
import { taxYearOf } from '../lib/dates.js';
import { capitalGains, classifyLot, fifoLots } from '../tax/gains/index.js';

export function createGainsLedger({ repo, rules }) {
  const packFor = (date) => rules.forDate(date)?.pack ?? null;

  /** Rebuild MF FIFO lots and holding costs. → FIFO warnings. Call inside the import's transaction. */
  function rebuildFifo() {
    const { lots, open, warnings } = fifoLots(repo.committedMfTransactions());
    repo.deleteFifoLots();
    repo.insertLots(lots.map((l) => ({ ...l, source: 'mf_fifo', import_id: null, tax_year: taxYearOf(l.sell_date) })));
    repo.setHoldingCosts(open);
    return warnings;
  }

  /** Classify every stored lot with the approved pack of its year (or record why it can't be). */
  function reclassify() {
    for (const lot of repo.allLots()) {
      const found = rules.forDate(lot.sell_date);
      const c = classifyLot(found?.pack ?? null, lot);
      repo.setClassification(lot.id, c.error ? { note: c.error } : { ...c, classified_with: found.version });
    }
  }

  /** The engine's view of one tax year: classified lots, set-off, head totals, calc input. */
  const year = (taxYear) => ({ ...capitalGains(packFor, repo.committedLots(taxYear), { taxYear }),
    pack_version: rules.forDate(`${Number(taxYear.slice(0, 4)) + 1}-03-31`)?.version ?? null });

  return { rebuildFifo, reclassify, year };
}
