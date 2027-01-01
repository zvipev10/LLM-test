import type { StoredInvoice } from '../database/invoiceService';
import { logger } from '../logger';

type MorningTokenResponse = {
  accessToken?: string;
  expiresAt?: number;
};

type MorningExpenseResponse = {
  id?: string | number;
  [key: string]: unknown;
};

type MorningAccountingClassification = {
  id?: string;
  key?: string;
  code?: string | number;
  name?: string;
  title?: string;
  irsCode?: number;
  parentIrsCode?: number;
  type?: number;
  vat?: number;
  group?: boolean;
  [key: string]: unknown;
};

type MorningExpenseAccountingClassification = {
  id: string;
  key: string;
  code: string;
  title: string;
  irsCode: number;
  type: number;
  vat: number;
};

export type MorningAccountingClassificationOption = {
  id: string;
  name: string | null;
  title: string | null;
  key: string | null;
  code: string | number | null;
  irsCode: number | null;
  parentIrsCode: number | null;
  type: number | null;
  vat: number | null;
  raw: MorningAccountingClassification;
};

type MorningFileUploadUrlResponse = {
  url?: string;
  fields?: Record<string, string | number | boolean>;
};

export class MorningApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly path: string,
    public readonly body: unknown
  ) {
    super(message);
    this.name = 'MorningApiError';
  }
}

let cachedToken: string | null = null;
let cachedTokenExpiresAt = 0;
let cachedAccountingClassifications: MorningAccountingClassification[] | null = null;

export function getMorningApiBase() {
  return (process.env.GREEN_INVOICE_API_BASE || 'https://sandbox.d.greeninvoice.co.il/api/v1').replace(/\/$/, '');
}

const getApiBase = getMorningApiBase;

export function isMorningSandbox() {
  return new URL(getApiBase()).hostname === 'sandbox.d.greeninvoice.co.il';
}

export function previewMorningReceipt(invoice: object) {
  return requestMorning<{ file: string }>('/documents/preview', {
    method: 'POST', body: JSON.stringify(invoice)
  });
}

export function createMorningReceipt(invoice: object) {
  return requestMorning<{ id: string; number: number; url?: { origin?: string } }>('/documents', {
    method: 'POST', body: JSON.stringify(invoice), signal: AbortSignal.timeout(20_000)
  });
}

function getFileUploadUrl() {
  if (process.env.GREEN_INVOICE_FILE_UPLOAD_URL) {
    return process.env.GREEN_INVOICE_FILE_UPLOAD_URL;
  }

  if (getApiBase().includes('sandbox')) {
    return 'https://api.sandbox.d.greeninvoice.co.il/file-upload/v1/url';
  }

  return 'https://apigw.greeninvoice.co.il/file-upload/v1/url';
}

function getRequiredEnv(name: string) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not configured`);
  }
  return value;
}

async function parseJsonResponse(response: Response) {
  const text = await response.text();
  if (!text) return {};

  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

async function requestMorning<T>(path: string, options: RequestInit = {}, useAuth = true): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string> | undefined) || {})
  };

  if (useAuth) {
    headers.Authorization = `Bearer ${await getMorningToken()}`;
  }

  const response = await fetch(`${getApiBase()}${path}`, {
    ...options,
    headers
  });

  const body = await parseJsonResponse(response);
  if (!response.ok) {
    logger.error({
      apiBase: getApiBase(),
      path,
      method: options.method || 'GET',
      status: response.status,
      body
    }, 'morning api request failed');

    const message =
      typeof body === 'object' && body !== null && 'message' in body
        ? String((body as { message?: unknown }).message)
        : typeof body === 'object' && body !== null && 'error' in body
          ? String((body as { error?: unknown }).error)
        : JSON.stringify(body);
    throw new MorningApiError(`Morning API ${response.status}: ${message}`, response.status, path, body);
  }

  return body as T;
}

async function requestMorningFileUploadUrl(expenseId: string) {
  const url = new URL(getFileUploadUrl());
  url.searchParams.set('context', 'expense');
  url.searchParams.set('data', JSON.stringify({ source: 5, id: expenseId, state: 'expense' }));

  const response = await fetch(url, {
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${await getMorningToken()}`
    }
  });

  const body = await parseJsonResponse(response);
  if (!response.ok) {
    throw new Error(`Morning file URL API ${response.status}: ${JSON.stringify(body)}`);
  }

  return body as MorningFileUploadUrlResponse;
}

async function getMorningToken() {
  const now = Date.now();
  if (cachedToken && cachedTokenExpiresAt > now + 60_000) {
    return cachedToken;
  }

  const startedAt = Date.now();
  const tokenUrl = process.env.GREEN_INVOICE_AUTH_URL || (getApiBase().includes('sandbox')
    ? 'https://api.sandbox.morning.dev/idp/v1/oauth/token'
    : 'https://api.morning.co/idp/v1/oauth/token');
  const response = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'client_credentials',
      client_id: getRequiredEnv('GREEN_INVOICE_API_ID'),
      client_secret: getRequiredEnv('GREEN_INVOICE_API_SECRET')
    })
  });
  const tokenResponse = await parseJsonResponse(response) as MorningTokenResponse & { error?: string };
  if (!response.ok) {
    throw new MorningApiError(`Morning authentication failed (${response.status}): ${tokenResponse.error || 'unknown error'}`, response.status, '/idp/v1/oauth/token', tokenResponse);
  }

  if (!tokenResponse.accessToken) {
    throw new Error('Morning API did not return an auth token');
  }

  cachedToken = tokenResponse.accessToken;
  const tokenExpiry =
    typeof tokenResponse.expiresAt === 'number'
      ? tokenResponse.expiresAt * 1000
        : Date.now() + 50 * 60 * 1000;
  cachedTokenExpiresAt = tokenExpiry;

  logger.info({
    durationMs: Date.now() - startedAt,
    apiBase: getApiBase()
  }, 'morning token refreshed');

  return cachedToken;
}

function formatDate(value: string | null | undefined) {
  return value || new Date().toISOString().slice(0, 10);
}

function formatAmount(value: number | null | undefined) {
  return Number((value ?? 0).toFixed(2));
}

function getExpenseId(response: MorningExpenseResponse) {
  if (typeof response.id === 'string') return response.id;
  if (typeof response.id === 'number') return String(response.id);
  return null;
}

async function buildMorningExpensePayload(invoice: StoredInvoice) {
  if (!invoice.id) {
    throw new Error('Invoice must be saved before sending to Morning');
  }
  if (!invoice.vendorName) {
    throw new Error('Invoice supplier is required before sending to Morning');
  }
  if (invoice.totalWithVat == null) {
    throw new Error('Invoice total is required before sending to Morning');
  }
  if (!invoice.morningCategoryId) {
    throw new Error('Morning category is required before sending invoice');
  }

  const invoiceDate = formatDate(invoice.date);
  const accountingClassification = await getExpenseAccountingClassification(invoice.morningCategoryId);
  logger.info({
    invoiceId: invoice.id,
    classificationId: accountingClassification.id,
    classificationKey: accountingClassification.key,
    classificationCode: accountingClassification.code,
    classificationTitle: accountingClassification.title,
    classificationIrsCode: accountingClassification.irsCode
  }, 'morning accounting classification prepared for expense');

  return {
    paymentType: Number(process.env.GREEN_INVOICE_EXPENSE_PAYMENT_TYPE || 11),
    currency: invoice.currency || 'ILS',
    currencyRate: 1,
    vat: formatAmount(invoice.vat),
    amount: formatAmount(invoice.totalWithVat),
    date: invoiceDate,
    dueDate: invoiceDate,
    reportingDate: invoiceDate.slice(0, 7) + '-01',
    documentType: Number(process.env.GREEN_INVOICE_EXPENSE_DOCUMENT_TYPE || 20),
    number: String(invoice.id),
    description: 'חסר',
    remarks: `Imported from VAT Report invoice ${invoice.id}`,
    supplier: {
      name: invoice.vendorName,
      active: true,
      country: 'IL'
    },
    accountingClassification,
    active: true,
    addRecipient: true,
    addAccountingClassification: true
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function collectAccountingClassifications(value: unknown, results: MorningAccountingClassification[] = []) {
  if (Array.isArray(value)) {
    value.forEach((item) => collectAccountingClassifications(item, results));
    return results;
  }

  if (!isObject(value)) return results;

  if (
    typeof value.id === 'string' &&
    (
      typeof value.title === 'string' ||
      typeof value.name === 'string' ||
      typeof value.key === 'string' ||
      typeof value.code === 'string' ||
      typeof value.code === 'number'
    )
  ) {
    results.push(value as MorningAccountingClassification);
  }

  Object.values(value).forEach((item) => collectAccountingClassifications(item, results));
  return results;
}

async function getAccountingClassifications(forceRefresh = false) {
  if (cachedAccountingClassifications && !forceRefresh) {
    return cachedAccountingClassifications;
  }

  const startedAt = Date.now();
  const response = await requestMorning<unknown>('/accounting/classifications/map');
  cachedAccountingClassifications = collectAccountingClassifications(response);

  logger.info({
    count: cachedAccountingClassifications.length,
    durationMs: Date.now() - startedAt
  }, 'morning accounting classifications fetched');

  return cachedAccountingClassifications;
}

export async function initializeMorningAccountingClassifications() {
  await getAccountingClassifications();
}

export async function refreshMorningAccountingClassifications() {
  return getAccountingClassifications(true);
}

function isSelectableAccountingClassification(classification: MorningAccountingClassification) {
  return Boolean(classification.id) && classification.group !== true;
}

function toAccountingClassificationOption(classification: MorningAccountingClassification): MorningAccountingClassificationOption {
  return {
    id: classification.id as string,
    name: classification.name || classification.title || null,
    title: classification.title || classification.name || null,
    key: classification.key || null,
    code: classification.code ?? null,
    irsCode: classification.irsCode ?? null,
    parentIrsCode: classification.parentIrsCode ?? null,
    type: classification.type ?? null,
    vat: classification.vat ?? null,
    raw: classification
  };
}

function normalizeExpenseAccountingClassification(
  classification: MorningAccountingClassification
): MorningExpenseAccountingClassification {
  const code = classification.code ?? classification.key;
  const irsCode = typeof classification.irsCode === 'number'
    ? classification.irsCode
    : Number(code);

  if (!classification.id) {
    throw new Error('Selected Morning category is missing an ID');
  }
  if (!Number.isFinite(irsCode)) {
    throw new Error('Selected Morning category is missing a numeric code');
  }

  return {
    id: classification.id,
    key: classification.key || String(code),
    code: String(code),
    title: classification.title || classification.name || String(code),
    irsCode,
    type: classification.type ?? 20,
    vat: classification.vat ?? 100
  };
}

export async function getMorningAccountingClassificationOptions(forceRefresh = false) {
  const classifications = await getAccountingClassifications(forceRefresh);

  return classifications
    .filter(isSelectableAccountingClassification)
    .map(toAccountingClassificationOption);
}

async function getExpenseAccountingClassification(categoryId: string) {
  const classifications = await getAccountingClassifications();
  const selected = classifications.find(
    (classification) => classification.id === categoryId && isSelectableAccountingClassification(classification)
  );

  if (!selected) {
    throw new Error('Selected Morning category is not available');
  }

  return normalizeExpenseAccountingClassification(selected);
}

export async function sendInvoiceToMorning(invoice: StoredInvoice) {
  const startedAt = Date.now();
  const payload = await buildMorningExpensePayload(invoice);

  let response: MorningExpenseResponse;
  try {
    response = await requestMorning<MorningExpenseResponse>('/expenses', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  } catch (error) {
    logger.error({
      invoiceId: invoice.id,
      vendorName: invoice.vendorName,
      date: invoice.date,
      totalWithVat: invoice.totalWithVat,
      totalWithoutVat: invoice.totalWithoutVat,
      vat: invoice.vat,
      morningCategoryId: invoice.morningCategoryId,
      payload,
      morningError: error instanceof MorningApiError
        ? {
            message: error.message,
            status: error.status,
            path: error.path,
            body: error.body
          }
        : {
            message: error instanceof Error ? error.message : String(error)
          }
    }, 'morning expense request failed');
    throw error;
  }

  const expenseId = getExpenseId(response);
  logger.info({
    invoiceId: invoice.id,
    expenseId,
    durationMs: Date.now() - startedAt
  }, 'invoice sent to morning');

  return {
    expenseId,
    response
  };
}

export async function updateInvoiceInMorning(invoice: StoredInvoice, expenseId: string) {
  if (!expenseId) {
    throw new Error('Morning expense ID is required before updating invoice');
  }

  const startedAt = Date.now();
  const payload = await buildMorningExpensePayload(invoice);

  let response: MorningExpenseResponse;
  try {
    response = await requestMorning<MorningExpenseResponse>(`/expenses/${encodeURIComponent(expenseId)}`, {
      method: 'PUT',
      body: JSON.stringify(payload)
    });
  } catch (error) {
    logger.error({
      invoiceId: invoice.id,
      expenseId,
      vendorName: invoice.vendorName,
      date: invoice.date,
      totalWithVat: invoice.totalWithVat,
      totalWithoutVat: invoice.totalWithoutVat,
      vat: invoice.vat,
      morningCategoryId: invoice.morningCategoryId,
      payload,
      morningError: error instanceof MorningApiError
        ? {
            message: error.message,
            status: error.status,
            path: error.path,
            body: error.body
          }
        : {
            message: error instanceof Error ? error.message : String(error)
          }
    }, 'morning expense update request failed');
    throw error;
  }

  logger.info({
    invoiceId: invoice.id,
    expenseId,
    durationMs: Date.now() - startedAt
  }, 'invoice updated in morning');

  return {
    expenseId: getExpenseId(response) || expenseId,
    response
  };
}

export async function uploadInvoiceFileToMorningExpense(params: {
  expenseId: string;
  invoiceId: number;
  fileName: string;
  mimeType?: string | null;
  fileBuffer: Buffer;
}) {
  const startedAt = Date.now();
  const uploadData = await requestMorningFileUploadUrl(params.expenseId);

  if (!uploadData.url || !uploadData.fields) {
    throw new Error('Morning did not return file upload URL fields');
  }

  const formData = new FormData();
  Object.entries(uploadData.fields).forEach(([field, value]) => {
    formData.append(field, String(value));
  });
  formData.append(
    'file',
    new Blob([new Uint8Array(params.fileBuffer)], { type: params.mimeType || 'application/octet-stream' }),
    params.fileName
  );

  const response = await fetch(uploadData.url, {
    method: 'POST',
    body: formData
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Morning file upload ${response.status}: ${body || response.statusText}`);
  }

  logger.info({
    invoiceId: params.invoiceId,
    expenseId: params.expenseId,
    durationMs: Date.now() - startedAt
  }, 'invoice file uploaded to morning');
}

type LedgerRow = {
  id: string; number: number | string; type: number; status: number;
  documentDate: string; amount: number; currency: string; amountOpened?: number;
  client?: { id?: string; name?: string };
};

export function ledgerFields(d: LedgerRow) {
  return { id: d.id, number: d.number, type: d.type, status: d.status,
    date: d.documentDate, amount: d.amount, currency: d.currency,
    remaining: d.amountOpened ?? null, clientId: d.client?.id, customer: d.client?.name };
}

export async function readLedger(query: { datesFor: string } | { id: string } | {
  page: number; pageSize: number; type: number[]; status?: number[]; clientId?: string; fromDate?: string; toDate?: string;
}) {
  if (getApiBase() !== 'https://api.greeninvoice.co.il/api/v1') throw new Error('Production Morning required');
  const signal = AbortSignal.timeout(18000);
  if ('datesFor' in query) {
    const path='/documents/'+query.datesFor;
    const d=await requestMorning<LedgerRow & {dueDate?:string; paymentDueDate?:string; url?:{origin?:string;he?:string}}>(path,{signal});
    if (![300,305].includes(d.type)) throw Error('Expected an invoice');
    const dueDate=d.dueDate || d.paymentDueDate || null;
    const result={number:d.number,date:d.documentDate,dueDate};
    if (dueDate) return result;
    const {pdfDates}=await import('./documentDates');
    const links=d.url?.origin ? d.url : await requestMorning<{origin?:string;he?:string}>(path+'/download/links',{signal});
    return {...result,printed:await pdfDates(links.origin || links.he || '')};
  }
  if ('id' in query) {
    const linked = await requestMorning<LedgerRow[]>('/documents/' + query.id + '/linked', { signal });
    return { items: linked.map(ledgerFields) };
  }
  const data = await requestMorning<{total:number; page:number; pages:number; items: LedgerRow[]}>(
    '/documents/search', { method: 'POST', body: JSON.stringify(query), signal });
  return { total: data.total, page: data.page, pages: data.pages, items: data.items.map(ledgerFields) };
}
