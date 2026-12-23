// NSE F&O Universe Service for OrderUnlock
// Fetches live F&O stock symbols and lot sizes from Angel's scrip master
// Replaces the hardcoded UNIVERSE in universe.js

import fs from 'node:fs';
import path from 'node:path';
import { SECTOR_MAP, getSectorMap } from './universe.js';

const INSTRUMENT_MASTER_URL = "https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json";
const TEST_PATTERNS = ["NSETEST"];
const CACHE_FILE = path.join(process.cwd(), 'data', 'fno_universe_cache.json');
const CACHE_TTL = 24 * 60 * 60 * 1000; // 24 hours

/**
 * Fetches F&O universe from Angel's scrip master
 * Returns array of { sym: string, sector: string, lot_size: number } objects
 */
export async function fetchFNOUniverse() {
  try {
    // Check cache first
    if (fs.existsSync(CACHE_FILE)) {
      const cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
      if (Date.now() - cache.timestamp < CACHE_TTL) {
        console.log(`Using cached F&O universe with ${cache.symbols.length} symbols`);
        return cache.symbols;
      }
    }
  } catch (error) {
    // Cache read failed, fetch fresh
  }

  console.log('Fetching live F&O universe from Angel scrip master...');

  try {
    const response = await fetch(INSTRUMENT_MASTER_URL, { timeout: 30000 });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const instruments = await response.json();

    // Collect unique symbols from stock-futures contracts
    const symbols = new Map(); // sym -> lot_size

    for (const item of instruments) {
      if (item.exch_seg !== "NFO") continue;
      if (item.instrumenttype !== "FUTSTK") continue;

      const name = (item.name || "").trim().toUpperCase();
      if (!name) continue;

      // Skip test symbols
      if (TEST_PATTERNS.some(pattern => name.includes(pattern))) continue;

      if (!symbols.has(name)) {
        try {
          symbols.set(name, parseInt(item.lotsize) || 1);
        } catch {
          symbols.set(name, 1);
        }
      }
    }

    if (symbols.size === 0) {
      throw new Error("No F&O symbols found in scrip master");
    }

    // Map symbols to sectors (simplified grouping based on existing sector logic)
    const symbolsWithSectors = Array.from(symbols.entries()).map(([sym, lot_size]) => ({
      sym,
      sector: determineSector(sym),
      lot_size
    }));

    // Sort alphabetically
    symbolsWithSectors.sort((a, b) => a.sym.localeCompare(b.sym));

    console.log(`Fetched ${symbolsWithSectors.length} F&O symbols`);

    // Cache the result
    try {
      const cacheDir = path.dirname(CACHE_FILE);
      if (!fs.existsSync(cacheDir)) {
        fs.mkdirSync(cacheDir, { recursive: true });
      }
      fs.writeFileSync(CACHE_FILE, JSON.stringify({
        timestamp: Date.now(),
        symbols: symbolsWithSectors
      }, null, 2));
    } catch (cacheError) {
      console.warn('Failed to cache F&O universe:', cacheError.message);
    }

    return symbolsWithSectors;
  } catch (error) {
    console.error('Failed to fetch F&O universe:', error.message);

    // Fallback to hardcoded universe if fetch fails
    console.log('Falling back to hardcoded universe');
    return getHardcodedUniverse();
  }
}

/**
 * Determine sector based on symbol — uses the shared SECTOR_MAP from universe.js.
 * Falls back to 'Others' for any symbol not yet in the map.
 */
function determineSector(symbol) {
  return SECTOR_MAP[symbol] || 'Others';
}

/**
 * Fallback to hardcoded universe (current implementation)
 */
function getHardcodedUniverse() {
  // Build from SECTOR_MAP — invert the map into sector→[syms] groups
  const groups = {};
  for (const [sym, sector] of Object.entries(SECTOR_MAP)) {
    (groups[sector] = groups[sector] || []).push(sym);
  }
  const out = [];
  for (const [sector, list] of Object.entries(groups)) {
    for (const sym of list) out.push({ sym, sector, lot_size: 1 });
  }
  return out;
}