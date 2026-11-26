import { Router } from 'express';
import { query, withTransaction } from '../config/database.js';
import { requireAuth } from '../middleware/authentication.js';
import { err, ok } from '../utils/responses.js';

export const pricingRouter = Router();
const units = { per_school_term: 'per school per term', per_admission: 'per admission', per_transfer: 'per transfer',
  per_student_year: 'per student per academic year', per_month: 'per month', per_year: 'per year' };
const analyticsTiers = [{ up_to_students: 1000, amount: 10000 }, { up_to_students: null, amount: 15000 }];
const defaults = [
  { key: 'academic_analytics', name: 'Academic Analytics', billing_unit: 'per_school_term', currency: 'KES', tiers: analyticsTiers },
  { key: 'financial_analytics', name: 'Financial Analytics', billing_unit: 'per_school_term', currency: 'KES', tiers: analyticsTiers },
  { key: 'zeroq_admissions', name: 'ZeroQ Admissions', billing_unit: 'per_admission', currency: 'KES', amount: 450 },
  { key: 'zeroq_transfers', name: 'ZeroQ Transfers', billing_unit: 'per_transfer', currency: 'KES', amount: 400 },
  { key: 'careergps', name: 'CareerGPS', billing_unit: 'per_student_year', currency: 'KES', amount: 1000 },
  { key: 'apex_ai_pro_monthly', name: 'Apex AI Pro (monthly)', billing_unit: 'per_month', currency: 'USD', amount: 5 },
  { key: 'apex_ai_pro_yearly', name: 'Apex AI Pro (yearly)', billing_unit: 'per_year', currency: 'USD', amount: 40 },
];
const numberAmount = (value) => typeof value === 'number' || typeof value === 'string'
  ? Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= 10_000_000 && /^\d+(?:\.\d{1,2})?$/.test(String(value).trim())
  : false;

async function components(client = { query }) {
  const [componentRows, tierRows] = await Promise.all([
    client.query('SELECT * FROM price_components'), client.query('SELECT t.component_id,t.up_to_students,t.amount FROM price_tiers t ORDER BY t.id'),
  ]);
  const dbRows = new Map(componentRows.rows.map((row) => [row.key, row]));
  const grouped = new Map();
  for (const tier of tierRows.rows) grouped.set(tier.component_id, [...(grouped.get(tier.component_id) || []), tier]);
  return defaults.map((d) => {
    const row = dbRows.get(d.key);
    const raw = row ? { ...row, tiers: grouped.get(row.id) || [] } : { ...d, id: null, description: null, is_active: true,
      updated_at: null, updated_by: null, tiers: d.tiers || [] };
    return { id: raw.id, key: d.key, name: raw.name, description: raw.description,
      billing_unit: d.billing_unit, billing_label: units[d.billing_unit], currency: d.currency,
      is_active: raw.is_active, amount: raw.amount === undefined || raw.amount === null ? null : Number(raw.amount),
      tiers: raw.tiers.map((t) => ({ up_to_students: t.up_to_students, amount: Number(t.amount) })),
      updated_at: raw.updated_at, updated_by: raw.updated_by };
  });
}

pricingRouter.get('/pricing', requireAuth('super_admin'), async (_req, res, next) => {
  try { return ok(res, await components()); } catch (error) { return next(error); }
});

pricingRouter.put('/pricing/:key', requireAuth('super_admin'), async (req, res, next) => {
  try {
    const d = defaults.find((row) => row.key === req.params.key);
    if (!d) return err(res, 'Unknown component', 404);
    const payload = req.body;
    if (!payload || Array.isArray(payload) || typeof payload !== 'object') return err(res, 'Send a JSON object', 400);
    const before = (await components()).find((row) => row.key === d.key);
    const changes = {}, errors = {};
    if (Object.hasOwn(payload, 'name')) {
      const name = typeof payload.name === 'string' ? payload.name.trim() : '';
      if (!name || name.length > 120) errors.name = 'Name is required (120 characters at most)'; else changes.name = name;
    }
    if (Object.hasOwn(payload, 'description')) {
      const desc = payload.description;
      if (desc !== null && (typeof desc !== 'string' || desc.length > 500)) errors.description = 'Description must be 500 characters or fewer';
      else changes.description = typeof desc === 'string' ? desc.trim() || null : null;
    }
    if (Object.hasOwn(payload, 'is_active')) {
      if (typeof payload.is_active !== 'boolean') errors.is_active = 'Must be true or false'; else changes.is_active = payload.is_active;
    }
    if (Object.hasOwn(payload, 'amount')) {
      if (before.tiers.length) errors.amount = 'This component is priced in tiers; edit the tiers instead';
      else if (!numberAmount(payload.amount)) errors.amount = 'Use a valid amount between 0 and 10,000,000 with at most 2 decimal places';
      else changes.amount = Number(payload.amount);
    }
    if (Object.hasOwn(payload, 'tiers')) {
      if (!before.tiers.length) errors.tiers = 'This component has one flat price; edit the amount instead';
      else if (!Array.isArray(payload.tiers) || payload.tiers.length < 2 || payload.tiers.length > 6) errors.tiers = 'Provide between 2 and 6 tiers';
      else {
        let previous = 0;
        const tiers = [];
        for (let i = 0; i < payload.tiers.length; i++) {
          const tier = payload.tiers[i], last = i === payload.tiers.length - 1;
          if (!tier || typeof tier !== 'object' || Array.isArray(tier)) { errors.tiers = 'Each tier needs a student limit and an amount'; break; }
          if (!numberAmount(tier.amount)) { errors.tiers = `Tier ${i + 1}: Enter a valid amount with at most 2 decimal places`; break; }
          if (last ? tier.up_to_students !== null : !Number.isInteger(tier.up_to_students) || tier.up_to_students <= previous) {
            errors.tiers = last ? 'The last tier must have no student limit (it covers every larger school)' : `Tier ${i + 1}: the student limit must be a whole number above ${previous.toLocaleString('en-US')}`;
            break;
          }
          if (!last) previous = tier.up_to_students;
          tiers.push({ up_to_students: tier.up_to_students, amount: Number(tier.amount) });
        }
        if (!errors.tiers) changes.tiers = tiers;
      }
    }
    if (!Object.keys(changes).length && !Object.keys(errors).length) errors._ = 'Nothing to update';
    if (Object.keys(errors).length) return err(res, 'Please fix the highlighted fields', 422, errors);

    await withTransaction(async (client) => {
      await client.query(`INSERT INTO price_components (key,name,description,billing_unit,currency,amount,is_active,updated_by,updated_at)
        VALUES ($1,$2,NULL,$3,$4,$5,true,NULL,NOW()) ON CONFLICT (key) DO NOTHING`,
      [d.key, d.name, d.billing_unit, d.currency, d.amount ?? null]);
      const locked = await client.query('SELECT * FROM price_components WHERE key=$1 FOR UPDATE', [d.key]);
      const row = locked.rows[0];
      const editable = ['name', 'description', 'is_active', 'amount'].filter((key) => Object.hasOwn(changes, key));
      if (editable.length) {
        const sets = editable.map((key, index) => `${key}=$${index + 1}`);
        sets.push('updated_by=$' + (editable.length + 1), 'updated_at=NOW()');
        await client.query(`UPDATE price_components SET ${sets.join(',')} WHERE id=$${editable.length + 2}`,
          [...editable.map((key) => changes[key]), req.user.id, row.id]);
      }
      if (changes.tiers) {
        await client.query('DELETE FROM price_tiers WHERE component_id=$1', [row.id]);
        for (const tier of changes.tiers) await client.query('INSERT INTO price_tiers (component_id,up_to_students,amount) VALUES ($1,$2,$3)',
          [row.id, tier.up_to_students, tier.amount]);
        await client.query('UPDATE price_components SET updated_by=$1,updated_at=NOW() WHERE id=$2', [req.user.id, row.id]);
      }
      const after = (await components(client)).find((item) => item.key === d.key);
      const snapshot = (item) => ({ name: item.name, is_active: item.is_active, amount: item.amount, tiers: item.tiers });
      await client.query(`INSERT INTO audit_logs (user_id,action,entity,entity_id,details,created_at)
        VALUES ($1,'pricing.updated','price_component',$2,$3,NOW())`,
      [req.user.id, row.id, { key: d.key, before: snapshot(before), after: snapshot(after) }]);
    });
    return ok(res, (await components()).find((row) => row.key === d.key));
  } catch (error) { return next(error); }
});
