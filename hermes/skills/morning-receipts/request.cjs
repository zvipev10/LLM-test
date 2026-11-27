const { mkdtemp, readFile, writeFile } = require('node:fs/promises');
const { dirname, join, resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

async function post(backend, operation, body) {
  const endpoint = new URL(`/api/receipts/${operation}`, backend);
  if (endpoint.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(endpoint.hostname)) {
    throw new Error('The Hermes receipt backend requires HTTPS');
  }

  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(40_000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
  } catch (error) {
    if (operation === 'issue') throw new Error('Issuance outcome is unknown. Check Morning before retrying.');
    throw error;
  }

  const result = await response.json().catch(() => null);
  if (operation === 'issue' && (!result || response.status >= 500)) {
    throw new Error('Issuance outcome is unknown. Check Morning before retrying.');
  }
  if (!response.ok || !result) throw new Error(`Backend request failed (${response.status}): ${JSON.stringify(result)}`);
  return result;
}

async function saveIssuedPdf(issued, requestFile) {
  const url = new URL(issued.pdfUrl);
  if (url.origin !== 'https://www.greeninvoice.co.il' || url.pathname !== '/api/v1/documents/download' ||
      url.username || url.password || !Number.isSafeInteger(issued.number)) {
    throw new Error('Unexpected Morning PDF link');
  }
  let reason = 'network error';
  for (const waitMs of [0, 1500, 3500, 7500]) {
    if (waitMs) await delay(waitMs);
    let pdf;
    try {
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000) });
      if (response.ok) {
        pdf = Buffer.from(await response.arrayBuffer());
        reason = 'response was not a PDF';
      } else {
        reason = `HTTP ${response.status}`;
        await response.body?.cancel();
      }
    } catch {
      reason = 'network error or timeout';
    }
    if (pdf?.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
      const directory = await mkdtemp(join(dirname(resolve(requestFile)), 'morning-pdf-'));
      const attachmentPath = join(directory, `invoice-receipt-${issued.number}.pdf`);
      await writeFile(attachmentPath, pdf, { mode: 0o600, flag: 'wx' });
      return attachmentPath;
    }
  }
  throw new Error(`Morning PDF download failed (${reason})`);
}

async function run() {
  const [operation, requestFile, previewFile] = process.argv.slice(2);
  if (!['create', 'preview', 'issue'].includes(operation) || !requestFile ||
      (operation === 'preview' && !previewFile)) {
    throw new Error('Usage: request.cjs <create|preview|issue> <request.json> [preview.pdf]');
  }

  const backend = process.env.HERMES_INVOICE_BACKEND_URL;
  if (!backend) throw new Error('The Hermes receipt backend URL must be configured');
  const input = JSON.parse(await readFile(requestFile, 'utf8'));
  if (operation === 'create') {
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Jerusalem', dateStyle: 'short' }).format(new Date());
    const receipt = { date: today, language: 'he', ...input };
    const preview = await post(backend, 'preview', receipt);
    if (preview.document?.type !== 320 || typeof preview.confirmation !== 'string' || typeof preview.sandbox !== 'boolean') {
      throw new Error('The backend did not return a valid tax invoice/receipt preview');
    }
    const issued = await post(backend, 'issue', { receipt, confirmation: preview.confirmation });
    const result = { ...issued, date: receipt.date, sandbox: preview.sandbox };
    try {
      result.attachmentPath = await saveIssuedPdf(issued, requestFile);
    } catch (error) {
      result.attachmentError = 'Document issued successfully, but the PDF could not be prepared for attachment';
      result.attachmentFailure = error.code ?? (error.message.startsWith('Morning PDF download failed') ? error.message : 'Invalid PDF link or local attachment error');
    }
    console.log(JSON.stringify(result));
    return;
  }

  const result = await post(backend, operation, input);
  if (operation === 'preview') {
    const { pdfBase64, ...details } = result;
    await writeFile(previewFile, Buffer.from(pdfBase64, 'base64'), { mode: 0o600, flag: 'wx' });
    console.log(JSON.stringify({ ...details, previewFile }));
    return;
  }
  console.log(JSON.stringify(result));
}

run().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
