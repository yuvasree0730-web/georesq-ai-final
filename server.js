'use strict';
require('dotenv').config();
const path = require('path');
const express = require('express');
const { runSample, runLive } = require('./orchestrator');

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self' https://cdnjs.cloudflare.com; style-src 'self' https://cdnjs.cloudflare.com; " +
    "img-src 'self' data: blob: https://*.tile.openstreetmap.org https://cdnjs.cloudflare.com; connect-src 'self'; frame-src https://www.google.com");
  next();
});
app.use(express.json({ limit: '6mb' }));
const send = (file) => (req, res) => res.sendFile(path.join(__dirname, file));
app.get('/', send('index.html'));
app.get('/app.js', send('app.js'));
app.get('/styles.css', send('styles.css'));

app.get('/api/health', (req, res) => res.json({ ok: true, geminiConfigured: Boolean(process.env.GEMINI_API_KEY) }));
app.get('/api/config', (req, res) => res.json({ mapsEmbedKey: process.env.GOOGLE_MAPS_API_KEY || '' }));
app.get('/api/sample', (req, res) => res.json(runSample()));

app.post('/api/analyze', async (req, res) => {
  if (!process.env.GEMINI_API_KEY) return res.status(503).json({ error: 'GEMINI_API_KEY is not set. Use the sample demo or add the key.' });
  try {
    const result = await runLive(req.body, { apiKey: process.env.GEMINI_API_KEY });
    if (result.error) return res.status(400).json(result);
    return res.json(result);
  } catch (err) {
    console.error('Analysis failed:', err.message);
    return res.status(502).json({ error: 'AI analysis failed. Please try again.' });
  }
});

if (require.main === module) {
  const port = process.env.PORT || 3000;
  app.listen(port, () => console.log(`GeoResQ AI running at http://localhost:${port}`));
}
module.exports = app;
