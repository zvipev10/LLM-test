import express, { Router } from 'express';

export const transcriptionRouter = Router();

transcriptionRouter.post('/audio/transcriptions', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (process.env.VERCEL !== '1' || req.get('x-vercel-forwarded-for') !== '151.145.93.180') {
    return res.status(403).json({ error: { message: 'Transcription is available from the Hermes VM only' } });
  }
  return next();
}, express.raw({ type: 'multipart/form-data', limit: '4mb' }), async (req, res) => {
  const contentType = req.get('content-type');
  if (!contentType || !Buffer.isBuffer(req.body) || !req.body.length) {
    return res.status(400).json({ error: { message: 'A multipart audio transcription request is required' } });
  }
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return res.status(503).json({ error: { message: 'Hosted transcription credentials are unavailable' } });

  try {
    const upstream = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
      headers: { 'Content-Type': contentType, Authorization: `Bearer ${apiKey}` },
      body: new Uint8Array(req.body)
    });
    const body = await upstream.json();
    return res.status(upstream.status).json(body);
  } catch {
    return res.status(502).json({ error: { message: 'Hosted transcription did not return a response' } });
  }
});
