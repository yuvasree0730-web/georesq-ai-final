# GeoResQ AI

Google-Powered Agentic Disaster Assessment & Emergency Response Intelligence Platform, aligned with ISRO's Disaster Management Support Programme (DMSP) and Earth Observation missions.

## 6 connected agents (`orchestrator.js`)
1. Imagery Intake - validates image/metadata, flags simulated vs user-supplied coordinates
2. Computer Vision - Gemini multimodal detection of people, vehicles, buildings (boxes `[ymin,xmin,ymax,xmax]`, 0-1000)
3. Damage Assessment - severity, affected area (sq m), multi-temporal change
4. Georeferencing - GNSS + altitude + focal length model, error vs 10 m target, explicit disclaimer for simulated coordinates
5. Spatial Intelligence - roads, facilities, isolated zones
6. Emergency Response - prioritised actions, resources, explainable reasoning

## Features
Sample Flood Demo (no API key needed), live Gemini upload, Canvas overlay + PNG download, Leaflet/OSM map with Google Maps link, GeoJSON/CSV export.

## Run
```
npm install
copy .env.example .env   (then add GEMINI_API_KEY)
npm test
npm start
```
Open http://localhost:3000. Deploy on Vercel and set `GEMINI_API_KEY`.

## Security
No hardcoded keys, `.env` ignored, MIME/size/base64 validation, safe DOM rendering (textContent), CSP headers, CSV formula-injection guard.

## Limitations
Sample data and facilities are simulated; georeferencing assumes a near-nadir camera. Not for real emergency use.
