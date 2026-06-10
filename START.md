# SUBDIVIDE — Quick Start

## Prerequisites
- Node.js 18+
- An Anthropic API key (for UDO parsing and Library import)

## First-time setup

```bash
# 1. Copy env file and add your API key
cp .env.example .env
# Edit .env and paste your ANTHROPIC_API_KEY

# 2. Install all dependencies
npm run install:all

# 3. Start development (server + client hot-reload)
npm run dev
```

The app opens at **http://localhost:3000** (React dev server).  
The Express API runs at **http://localhost:3001**.

## Production build

```bash
npm run build      # builds React into client/build/
npm start          # serves everything from Express on port 3001
```

Then open **http://localhost:3001**

## Workflow

1. **Parcel Lookup** — Enter a Wake County PIN in the search bar. The real parcel shape loads from ArcGIS.
2. **Set Lot Mix** — Drag the TH/SF sliders in the left panel. They must sum to 100%.
3. **Roads** → Click **🛣 Roads** to generate the spine + loop network.
4. **Lots** → Click **🏠 Lots** to run the layout engine. Site Data Table appears at right.
5. **UDO** — Upload a zoning ordinance PDF to auto-extract setbacks and override defaults.
6. **Export** — PNG exports the canvas; PDF generates a civil-engineer-style site data sheet.
7. **Library** tab — Drag sketch PDFs to import. Claude Opus extracts site data. Use for calibration.

## Reference target (Patterson Rd / McAdams)
- 140.28 AC · 293 lots · 2.08 du/ac
- 24' TH 30% · 40' SF 29% · 50' SF 25% · 60' SF 16%
- 27% TCA · 3.5% ROS · 11 SCMs
