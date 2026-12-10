import express from 'express';
import { createLookups } from './lookups.js';
import { createShoppingService } from './service.js';
import { record, ShoppingError } from './validation.js';

const parse = express.json({ limit: '256kb', inflate: false });
export function parseShoppingJson(req, res, next) {
  const empty = req.headers['content-length'] === '0' || (!req.headers['content-length'] && !req.headers['transfer-encoding']);
  if (empty) { req.body = {}; return next(); }
  if (!req.is('application/json')) return res.status(400).json({ error: { code: 'SHOPPING_INVALID', message: 'Send an application/json body.' } });
  parse(req, res, err => {
    if (!err) return next();
    const message = err.type === 'entity.too.large' ? 'Body exceeds 256 KB.' : 'Invalid JSON request body.';
    return res.status(400).json({ error: { code: 'SHOPPING_INVALID', message } });
  });
}

export function createShoppingApi({ service = createShoppingService(), lookups = createLookups() } = {}) {
  const router = express.Router();
  const route = fn => async (req, res, next) => {
    try {
      if (['POST', 'PUT'].includes(req.method)) record(req.body, 'request body');
      res.json(await fn(req));
    } catch (err) { next(err); }
  };
  router.get('/country', route(() => service.country()));
  router.put('/country', route(r => service.setCountry(r.body.country, r.body.requestId)));
  router.get('/profiles/:country', route(r => service.profile(r.params.country)));
  router.put('/profiles/:country', route(r => service.putProfile(r.params.country, r.body)));
  router.get('/requests', route(r => service.list(r.query.limit)));
  router.post('/requests', route(r => service.create(r.body)));
  router.get('/requests/:id', route(r => service.get(r.params.id)));
  router.post('/requests/:id/steps', route(r => service.step(r.params.id, r.body)));
  router.post('/requests/:id/offers', route(r => service.offers(r.params.id, r.body)));
  router.post('/requests/:id/stores', route(r => service.recordStore(r.params.id, r.body)));
  router.get('/stores/:domain', route(r => service.cached(r.params.domain, r.query.country)));
  router.post('/lookups/domain', route(r => lookups.domain(r.body)));
  router.post('/lookups/company', route(r => lookups.company(r.body)));
  router.post('/requests/:id/rank', route(r => service.rank(r.params.id)));
  router.post('/requests/:id/finish', route(r => service.finish(r.params.id, r.body)));
  router.use((_req, res) => res.status(404).json({ error: { code: 'SHOPPING_NOT_FOUND', message: 'Shopping endpoint was not found.' } }));
  router.use((err, _req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof URIError) return res.status(400).json({ error: { code: 'SHOPPING_INVALID', message: 'Invalid URL encoding.' } });
    if (!(err instanceof ShoppingError)) {
      return res.status(502).json({ error: { code: 'SHOPPING_LOOKUP_FAILED', message: 'Shopping data is temporarily unavailable.' } });
    }
    return res.status(err.status).json({ error: { code: err.code, message: err.message } });
  });
  return router;
}

