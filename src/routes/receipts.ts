import { ledgerRouter } from "./ledger";
import { createHash } from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import {
  createMorningReceipt, getMorningApiBase, isMorningSandbox, MorningApiError, previewMorningReceipt
} from '../services/morningClient';

export const receiptRouter = Router();

const hermesVmAddress = '151.145.93.180';

receiptRouter.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (process.env.VERCEL !== '1' || req.get('x-vercel-forwarded-for') !== hermesVmAddress) {
    return res.status(403).json({ error: 'Receipt API is available from the Hermes VM only' });
  }
  return next();
});

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}, 'Invalid calendar date');

const paymentText = z.string().trim().min(1).max(100);
const paymentDetails = {
  date,
  amount: z.number().positive().max(1_000_000_000).multipleOf(0.01)
};
const paymentSchema = z.discriminatedUnion('method', [
  z.object({ ...paymentDetails, method: z.literal('cash') }).strict(),
  z.object({ ...paymentDetails, method: z.literal('bit'), transactionId: paymentText.optional() }).strict(),
  z.object({ ...paymentDetails, method: z.literal('paybox'), transactionId: paymentText.optional() }).strict(),
  z.object({ ...paymentDetails, method: z.literal('card'), cardNum: z.string().regex(/^\d{4}$/).optional() }).strict(),
  z.object({ ...paymentDetails, method: z.literal('bank-transfer'), bankName: paymentText.optional(),
    bankBranch: paymentText.optional(), bankAccount: paymentText.optional() }).strict()
]);
const paymentTypes = { cash: 1, card: 3, 'bank-transfer': 4, bit: 10, paybox: 10 };
const paymentApps = { bit: 1, paybox: 3 };

const commonFields = {
  customerName: z.string().trim().min(1).max(150),
  date,
  language: z.enum(['he', 'en']),
  description: z.string().trim().min(1).max(500),
};
const receiptSchema = z.union([
  z.object({
    ...commonFields,
    documentType: z.literal(320).optional(),
    payments: z.array(paymentSchema).min(1).max(50)
  }).strict(),
  z.object({
    ...commonFields,
    documentType: z.literal(300),
    amount: paymentDetails.amount,
    dueDate: date.optional()
  }).strict()
]);

function prepareReceipt(input: z.infer<typeof receiptSchema>) {
  const client = { name: input.customerName, add: false, emails: [] };
  const totalAgorot = input.documentType === 300
    ? Math.round(input.amount * 100)
    : input.payments.reduce((total, { amount }) => total + Math.round(amount * 100), 0);
  return {
    recipients: client.emails,
    document: {
      type: input.documentType ?? 320,
      date: input.date,
      description: input.description,
      lang: input.language,
      currency: 'ILS',
      vatType: 0,
      client,
      income: [{
        description: input.description,
        quantity: 1,
        price: totalAgorot / 100,
        currency: 'ILS',
        vatType: 1
      }],
      ...(input.documentType === 300 ? (input.dueDate ? { dueDate: input.dueDate } : {}) : {
        payment: input.payments.map(({ method, amount, ...details }) => ({
          ...details, type: paymentTypes[method], price: amount, currency: 'ILS',
          ...(method === 'bit' || method === 'paybox' ? { appType: paymentApps[method] } : {})
        }))
      })
    }
  };
}

const previewLifetimeMs = 15 * 60_000;

function previewFingerprint(expires: number, prepared: ReturnType<typeof prepareReceipt>) {
  return createHash('sha256').update(JSON.stringify([expires, getMorningApiBase(), prepared])).digest('hex');
}

receiptRouter.post('/preview', async (req, res) => {
  const input = receiptSchema.safeParse(req.body);
  if (!input.success) return res.status(400).json({ error: input.error.issues });
  try {
    const prepared = prepareReceipt(input.data);
    const { file } = await previewMorningReceipt(prepared.document);
    if (typeof file !== 'string' || !file.startsWith('JVBERi0')) throw new Error('Missing preview PDF');
    const expires = Date.now() + previewLifetimeMs;
    const confirmation = `${expires}.${previewFingerprint(expires, prepared)}`;
    return res.json({ ...prepared, sandbox: isMorningSandbox(), pdfBase64: file, confirmation });
  } catch {
    return res.status(502).json({ error: 'Morning could not generate a preview for this customer and receipt' });
  }
});

receiptRouter.post('/issue', async (req, res) => {
  const input = receiptSchema.safeParse(req.body?.receipt);
  const confirmation = z.string().regex(/^\d{13}\.[a-f0-9]{64}$/).safeParse(req.body?.confirmation);
  if (!input.success || !confirmation.success) return res.status(400).json({ error: 'A valid receipt and preview confirmation are required' });
  const [expiry, fingerprint] = confirmation.data.split('.');
  const expires = Number(expiry);
  const remaining = expires - Date.now();
  if (remaining <= 0 || remaining > previewLifetimeMs) {
    return res.status(409).json({ error: 'Preview expired or invalid. Generate a new preview.' });
  }

  const prepared = prepareReceipt(input.data);
  if (previewFingerprint(expires, prepared) !== fingerprint) {
    return res.status(409).json({ error: 'Receipt or customer details changed. Generate a new preview.' });
  }

  try {
    const issued = await createMorningReceipt(prepared.document);
    if (!issued.id || !Number.isInteger(issued.number)) throw new Error('Missing issued document metadata');
    return res.status(201).json({ id: issued.id, number: issued.number, pdfUrl: issued.url?.origin ?? null });
  } catch (error) {
    if (error instanceof MorningApiError && [400, 422].includes(error.status) && error.path === '/documents') {
      return res.status(422).json({ error: 'Morning rejected the receipt', details: error.message });
    }
    return res.status(502).json({ error: 'Morning issuance outcome is unknown. Check Morning before retrying.', outcome: 'unknown' });
  }
});

receiptRouter.use(ledgerRouter);
