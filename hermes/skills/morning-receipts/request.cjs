const { readFile, writeFile } = require('node:fs/promises');

async function run() {
  const [operation, requestFile, previewFile] = process.argv.slice(2);
  if (!['customers/search', 'preview', 'issue'].includes(operation) || !requestFile ||
      (operation === 'preview' && !previewFile)) {
    throw new Error('Usage: request.cjs <customers/search|preview|issue> <request.json> [preview.pdf]');
  }

  const token = process.env.HERMES_RECEIPT_TOKEN;
  const backend = process.env.HERMES_INVOICE_BACKEND_URL;
  if (!token || !backend) throw new Error('The Hermes receipt backend URL and token must be configured');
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
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: await readFile(requestFile)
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
