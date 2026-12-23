// Daily Market Hours Sync Service
// Fetches the latest F&O universe and scrip master from Angel Broking every day
// after market hours (e.g., at 15:45 IST) and updates fno-universe.json and last-sync.txt.

import fs from 'node:fs';
import path from 'node:path';

const INSTRUMENT_MASTER_URL = "https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json";

export async function checkAndSyncUniverse(dataDir) {
  const universeFile = path.join(dataDir, 'fno-universe.json');
  const syncFile = path.join(dataDir, 'last-sync.txt');

  try {
    let shouldSync = false;
    if (!fs.existsSync(universeFile) || !fs.existsSync(syncFile)) {
      shouldSync = true;
    } else {
      const lastSyncTime = new Date(fs.readFileSync(syncFile, 'utf8').trim()).getTime();
      const now = Date.now();
      // Sync if more than 20 hours have passed since last sync
      if (now - lastSyncTime > 20 * 60 * 60 * 1000) {
        shouldSync = true;
      }
    }

    if (!shouldSync) {
      console.log('[Sync Service] fno-universe.json is up to date.');
      return;
    }

    console.log('[Sync Service] Fetching latest F&O universe from Angel scrip master...');
    const response = await fetch(INSTRUMENT_MASTER_URL, { timeout: 30000 });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const instruments = await response.json();

    const symbols = [];
    const seen = new Set();
    for (const item of instruments) {
      if (item.exch_seg !== 'NFO' || item.instrumenttype !== 'FUTSTK') continue;
      const name = (item.name || '').trim().toUpperCase();
      if (!name || name.includes('NSETEST')) continue;
      if (!seen.has(name)) {
        seen.add(name);
        symbols.push({
          symbol: name,
          name: item.symbol || name,
          lot_size: parseInt(item.lotsize) || 1,
          token: item.token,
          expiry: item.expiry,
          strike: item.strike || '-1.000000',
          instrument_type: item.instrumenttype,
        });
      }
    }

    if (symbols.length > 0) {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(universeFile, JSON.stringify({ universe: symbols }, null, 2));
      const nowIso = new Date().toISOString();
      fs.writeFileSync(syncFile, nowIso);
      console.log(`[Sync Service] Successfully updated fno-universe.json with ${symbols.length} symbols. Last sync: ${nowIso}`);
    }
  } catch (e) {
    console.warn('[Sync Service] Background F&O sync failed:', e.message);
  }
}
