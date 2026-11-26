import { createHmac, timingSafeEqual } from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import {
  createMorningReceipt, getMorningApiBase, getMorningSalesCustomer, isMorningSandbox, MorningApiError,
  previewMorningReceipt, searchMorningSalesCustomers
} from '../services/morningClient';

export const receiptRouter = Router();

function digest(secret: string, value: string) {
  return createHmac('sha256', secret).update(value).digest();
}

receiptRouter.use((req, res, next) => {
  const secret = process.env.HERMES_RECEIPT_TOKEN;
  res.set('Cache-Control', 'no-store');
  if (!secret) return res.status(503).json({ error: 'Receipt API is disabled' });
  if (!timingSafeEqual(digest(secret, req.get('authorization') ?? ''), digest(secret, `Bearer ${secret}`))) {
    return res.status(401).json({ error: 'Unauthorized' });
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
  z.object({ ...paymentDetails, method: z.literal('cheque'), bankName: paymentText,
    bankBranch: paymentText, bankAccount: paymentText, chequeNum: paymentText }).strict(),
  z.object({ ...paymentDetails, method: z.literal('card'), cardNum: z.string().regex(/^\d{4}$/).optional() }).strict(),
  z.object({ ...paymentDetails, method: z.literal('bank-transfer'), bankName: paymentText.optional(),
    bankBranch: paymentText.optional(), bankAccount: paymentText.optional() }).strict()
]);
const paymentTypes = { cash: 1, cheque: 2, card: 3, 'bank-transfer': 4 };

const receiptSchema = z.object({
  customerId: z.string().uuid(),
  date,
  language: z.enum(['he', 'en']),
  description: z.string().trim().min(1).max(500).optional(),
  payments: z.array(paymentSchema).min(1).max(50)
}).strict();

async function prepareReceipt(input: z.infer<typeof receiptSchema>) {
  const customer = await getMorningSalesCustomer(input.customerId);
  if (!customer.active || customer.id !== input.customerId || !customer.name || typeof customer.send !== 'boolean') {
    throw new Error('Morning customer could not be verified');
  }
  const recipients = customer.send ? customer.emails ?? [] : [];
  return {
    recipients,
    document: {
      type: 400,
      date: input.date,
      description: input.description,
      lang: input.language,
      currency: 'ILS',
      vatType: 0,
      client: { id: customer.id, name: customer.name, taxId: customer.taxId, emails: recipients },
      income: [],
      payment: input.payments.map(({ method, amount, ...details }) => ({
        ...details, type: paymentTypes[method], price: amount, currency: 'ILS'
      }))
    }
  };
}

function signPreview(expires: number, prepared: Awaited<ReturnType<typeof prepareReceipt>>) {
  const secret = process.env.HERMES_RECEIPT_TOKEN!;
  return digest(secret, JSON.stringify(['receipt-preview', expires, getMorningApiBase(), prepared]));
}

receiptRouter.post('/customers/search', async (req, res) => {
  const name = z.string().trim().min(1).max(150).safeParse(req.body?.name);
  if (!name.success) return res.status(400).json({ error: 'Customer name is required' });
  try {
    const { items } = await searchMorningSalesCustomers(name.data);
    return res.json({ customers: items.map(({ id, name, taxId }) => ({ id, name, taxId })) });
  } catch {
    return res.status(502).json({ error: 'Morning customer lookup failed' });
  }
});

receiptRouter.post('/preview', async (req, res) => {
  const input = receiptSchema.safeParse(req.body);
  if (!input.success) return res.status(400).json({ error: input.error.issues });
  try {
    const prepared = await prepareReceipt(input.data);
    const { file } = await previewMorningReceipt(prepared.document);
    if (typeof file !== 'string' || !file.startsWith('JVBERi0')) throw new Error('Missing preview PDF');
    const expires = Date.now() + 15 * 60_000;
    const confirmation = `${expires}.${signPreview(expires, prepared).toString('hex')}`;
    return res.json({ ...prepared, sandbox: isMorningSandbox(), pdfBase64: file, confirmation });
  } catch {
    return res.status(502).json({ error: 'Morning could not generate a preview for this customer and receipt' });
  }
});

receiptRouter.post('/issue', async (req, res) => {
  const input = receiptSchema.safeParse(req.body?.receipt);
  const confirmation = z.string().regex(/^\d{13}\.[a-f0-9]{64}$/).safeParse(req.body?.confirmation);
  if (!input.success || !confirmation.success) return res.status(400).json({ error: 'A valid receipt and preview confirmation are required' });
  const [expiry, signature] = confirmation.data.split('.');
  const expires = Number(expiry);
  if (expires <= Date.now()) return res.status(409).json({ error: 'Preview expired. Generate a new preview.' });

  let prepared;
  try {
    if (!isMorningSandbox() && process.env.HERMES_RECEIPT_ALLOW_PRODUCTION !== 'true') {
      return res.status(403).json({ error: 'Production receipt issuance is disabled' });
    }
    prepared = await prepareReceipt(input.data);
    if (!timingSafeEqual(signPreview(expires, prepared), Buffer.from(signature, 'hex'))) {
      return res.status(409).json({ error: 'Receipt or customer details changed. Generate a new preview.' });
    }
  } catch {
    return res.status(502).json({ error: 'Customer details could not be verified before issuance' });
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
