import { verify } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { MorningApiError, readLedger } from '../services/morningClient';

const publicKey = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAxZQn0MGwYkVo8Yw6NCutf8a6GP9ZQ/KzJsDhKqxuBF0=
-----END PUBLIC KEY-----`;
const querySchema = z.union([
  z.object({ datesFor: z.string().uuid() }).strict(),
  z.object({ id: z.string().uuid() }).strict(),
  z.object({
    page: z.number().int().positive().max(10000),
    pageSize: z.number().int().positive().max(100),
    type: z.array(z.number().int().refine(t => [300,305,320,330,400].includes(t))).min(1).max(5),
    status: z.array(z.number().int().min(0).max(4)).min(1).max(5).optional(),
    fromDate: z.string().date().optional(),
    toDate: z.string().date().optional(),
    clientId: z.string().uuid().optional()
  }).strict()
]);
export const ledgerRouter = Router();
ledgerRouter.post('/ledger', async (req, res) => {
  const time = req.get('x-ledger-time') || '';
  const signature = req.get('x-ledger-signature') || '';
  if (!/^\d{13}$/.test(time) || Math.abs(Date.now()-Number(time)) > 60000 ||
      !verify(null, Buffer.from('ledger-v1\n'+time+'\n'+JSON.stringify(req.body)),
        publicKey, Buffer.from(signature, 'base64'))) {
    return res.status(403).json({error:'Signature required'});
  }
  const parsed = querySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({error:'Invalid query'});
  try {
    return res.json(await readLedger(parsed.data));
  } catch (err) {
    return res.status(502).json({error:'Morning lookup failed',
      upstream: err instanceof MorningApiError ? err.status : undefined});
  }
});
