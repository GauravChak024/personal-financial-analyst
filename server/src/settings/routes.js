// /api/settings: model providers and the model used for each role.
import { Router } from 'express';
import { found, idParam } from '../http/errors.js';
import { ROLES, OPTIONAL_ROLES } from '../providers/repo.js';
import { PRESETS } from '../providers/presets.js';
import { listModels as defaultListModels } from '../providers/models.js';

export function settingsRouter({ providers, tester, listModels = defaultListModels }) {
  const r = Router();

  r.get('/presets', (_req, res) => res.json(PRESETS));
  r.get('/key-place', (_req, res) => res.json({ place: providers.keyPlace }));
  r.get('/providers', (_req, res) => res.json(providers.list()));
  r.post('/providers', (req, res) => res.status(201).json(providers.create(req.body ?? {})));
  r.put('/providers/:id', (req, res) => res.json(found(providers.update(idParam(req), req.body ?? {}))));
  r.delete('/providers/:id', (req, res) => { found(providers.remove(idParam(req))); res.status(204).end(); });

  r.post('/providers/:id/test', async (req, res) => {
    const pid = idParam(req);
    const { provider, key } = found(providers.withKey(pid));
    const result = await tester(provider, key);
    providers.saveTest(pid, result);
    res.json(result);
  });

  // POST, not GET: it makes an outbound call with the stored key, so it must come from our own page (Origin check).
  r.post('/providers/:id/models', async (req, res) => {
    const { provider, key } = found(providers.withKey(idParam(req)));
    try {
      res.json(await listModels(provider, key));
    } catch (e) {
      res.status(502).json({ error: `could not list models: ${String(e.message ?? e).slice(0, 240)}` });
    }
  });

  r.get('/roles', (_req, res) => res.json({ roles: ROLES, optional: OPTIONAL_ROLES, mapping: providers.roles() }));
  r.put('/roles/:role', (req, res) => {
    const { provider_id, model } = req.body ?? {};
    res.json(providers.setRole(req.params.role, Number(provider_id), typeof model === 'string' ? model : ''));
  });
  r.delete('/roles/:role', (req, res) => { providers.clearRole(req.params.role); res.status(204).end(); });

  return r;
}
