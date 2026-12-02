// The user's age band, preferred regime and manual tax entries per year.
import { ValidationError } from '../lib/errors.js';
import { CalcInputError, normaliseInput } from './engine/input.js';
import { AGE_BANDS } from './pack-schema.js';

const now = () => new Date().toISOString();

export function createProfileRepo(db) {
  function get(year) {
    const r = db.prepare('SELECT * FROM tax_profile WHERE tax_year = ?').get(year);
    return r ? { tax_year: year, age_band: r.age_band, regime_preference: r.regime_preference, manual: JSON.parse(r.manual_json), updated_at: r.updated_at }
      : { tax_year: year, age_band: 'below_60', regime_preference: null, manual: {}, updated_at: null };
  }

  function put(year, body = {}) {
    const cur = get(year);
    const next = { age_band: body.age_band ?? cur.age_band, regime_preference: body.regime_preference === undefined ? cur.regime_preference : body.regime_preference,
      manual: body.manual ?? cur.manual };
    if (!AGE_BANDS.includes(next.age_band)) throw new ValidationError(`age_band: one of ${AGE_BANDS.join(', ')}`);
    if (![null, 'new', 'old'].includes(next.regime_preference)) throw new ValidationError('regime_preference: new, old or null');
    if (!next.manual || typeof next.manual !== 'object' || Array.isArray(next.manual)) throw new ValidationError('manual: an object (a partial calc input in rupees)');
    if ('regime' in next.manual || 'age_band' in next.manual) throw new ValidationError('manual: set regime_preference and age_band on the profile, not in manual');
    try { normaliseInput(next.manual); } catch (e) {
      if (e instanceof CalcInputError) throw new ValidationError(`manual: ${e.message}`);
      throw e;
    }
    db.prepare(`INSERT INTO tax_profile (tax_year, age_band, regime_preference, manual_json, updated_at) VALUES (?,?,?,?,?)
      ON CONFLICT(tax_year) DO UPDATE SET age_band = excluded.age_band, regime_preference = excluded.regime_preference,
      manual_json = excluded.manual_json, updated_at = excluded.updated_at`)
      .run(year, next.age_band, next.regime_preference, JSON.stringify(next.manual), now());
    return get(year);
  }

  return { get, put };
}
