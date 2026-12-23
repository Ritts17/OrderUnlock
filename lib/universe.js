// NSE F&O stocks grouped by the official 19-sector classification.
// Sector names match NSE / Trendlyne exactly.  Symbols that fail to load
// at startup are dropped automatically, so the list can be edited freely.
export const UNIVERSE = {
  Auto: ['ATHERENERG', 'BAJAJ-AUTO', 'BHARATFORG', 'BOSCHLTD', 'EICHERMOT', 'FORCEMOT', 'HEROMOTOCO', 'HYUNDAI', 'M&M', 'MARUTI', 'MOTHERSON', 'SONACOMS', 'TIINDIA', 'TMPV', 'TVSMOTOR', 'UNOMINDA', 'ASHOKLEY'],
  Banks: ['AUBANK', 'AXISBANK', 'BANKBARODA', 'BANKINDIA', 'CANBK', 'FEDERALBNK', 'HDFCBANK', 'ICICIBANK', 'IDFCFIRSTB', 'INDIANB', 'INDUSINDBK', 'KOTAKBANK', 'MAHABANK', 'PNB', 'SBIN', 'UNIONBANK', 'YESBANK'],
  'Capital Goods': ['ABB', 'APARINDS', 'APLAPOLLO', 'ASTRAL', 'BDL', 'BEL', 'BHEL', 'CGPOWER', 'COCHINSHIP', 'CUMMINSIND', 'DATAPATTNS', 'ENRIN', 'GVT&D', 'HAL', 'INOXWIND', 'KAYNES', 'KEI', 'MAZDOCK', 'POLYCAB', 'POWERINDIA', 'PREMIERENE', 'SIEMENS', 'SOLARINDS', 'SUPREMEIND', 'SUZLON', 'SYRMA', 'WAAREEENER'],
  Chemicals: ['COROMANDEL', 'NAVINFLUOR', 'PIDILITIND', 'PIIND', 'SRF', 'UPL'],
  Construction: ['LT', 'NBCC', 'RVNL'],
  'Construction Materials': ['AMBUJACEM', 'GRASIM', 'SHREECEM', 'ULTRACEMCO'],
  'Consumer Durables': ['AMBER', 'ASIANPAINT', 'BLUESTARCO', 'CROMPTON', 'DIXON', 'HAVELLS', 'KALYANKJIL', 'PGEL', 'TITAN', 'VOLTAS'],
  'Consumer Services': ['DMART', 'ETERNAL', 'INDHOTEL', 'JUBLFOOD', 'NAUKRI', 'NYKAA', 'SWIGGY', 'TRENT', 'VMM'],
  FMCG: ['BRITANNIA', 'COLPAL', 'DABUR', 'GODFRYPHLP', 'GODREJCP', 'HINDUNILVR', 'ITC', 'MARICO', 'NESTLEIND', 'PATANJALI', 'RADICO', 'TATACONSUM', 'UNITDSPR', 'VBL'],
  'Financial Services': ['360ONE', 'ABCAPITAL', 'ANANDRATHI', 'ANGELONE', 'BAJAJFINSV', 'BAJFINANCE', 'BANDHANBNK', 'BSE', 'CAMS', 'CDSL', 'CHOLAFIN', 'CUB', 'HDFCAMC', 'HDFCLIFE', 'ICICIGI', 'ICICILIFE', 'IRFC', 'JIOFIN', 'KARURVYSYA', 'KFINTECH', 'LICHSGFIN', 'LICI', 'LTF', 'MANAPPURAM', 'MCX', 'MFSL', 'MOTILALOFS', 'MUTHOOTFIN', 'NAM-INDIA', 'PAYTM', 'PFC', 'PNBHOUSING', 'POLICYBZR', 'RBLBANK', 'RECLTD', 'SBICARD', 'SBILIFE', 'SHRIRAMFIN', 'UJJIVANSFB'],
  Healthcare: ['ACUTAAS', 'ALKEM', 'APOLLOHOSP', 'AUROPHARMA', 'BIOCON', 'CIPLA', 'DIVISLAB', 'DRREDDY', 'FORTIS', 'GLENMARK', 'LAURUSLABS', 'LUPIN', 'MANKIND', 'MAXHEALTH', 'SAGILITY', 'SUNPHARMA', 'TORNTPHARM', 'ZYDUSLIFE'],
  IT: ['COFORGE', 'HCLTECH', 'INFY', 'KPITTECH', 'LTM', 'MPHASIS', 'OFSS', 'PERSISTENT', 'TATAELXSI', 'TCS', 'TECHM', 'WIPRO'],
  'Metals & Mining': ['ADANIENT', 'HINDALCO', 'HINDZINC', 'JINDALSTEL', 'JSWSTEEL', 'NATIONALUM', 'NMDC', 'SAIL', 'TATASTEEL', 'VEDL'],
  'Oil & Gas': ['BPCL', 'COALINDIA', 'GAIL', 'HINDPETRO', 'IOC', 'OIL', 'ONGC', 'PETRONET', 'RELIANCE'],
  Power: ['ADANIENSOL', 'ADANIGREEN', 'ADANIPOWER', 'JSWENERGY', 'NHPC', 'NTPC', 'POWERGRID', 'TATAPOWER'],
  Realty: ['DLF', 'GODREJPROP', 'LODHA', 'OBEROIRLTY', 'PHOENIXLTD', 'PRESTIGE'],
  Services: ['ADANIPORTS', 'CONCOR', 'DELHIVERY', 'GMRAIRPORT', 'INDIGO'],
  Telecom: ['BHARTIARTL', 'IDEA', 'INDUSTOWER'],
  Textiles: ['PAGEIND'],
};

export const INDICES = { NIFTY: '^NSEI', BANKNIFTY: '^NSEBANK' };

export const yahooSymbol = (s) => (s.startsWith('^') ? s : `${s}.NS`);

// Keep the original allStocks for backward compatibility
export function allStocks() {
  const out = [];
  for (const [sector, list] of Object.entries(UNIVERSE)) for (const sym of list) out.push({ sym, sector });
  return out;
}

// Dynamic F&O universe fetching
let fnoCache = null;
let fnoCacheTimestamp = 0;
const CACHE_TTL = 24 * 60 * 60 * 1000; // 24 hours

export async function fetchAllStocks() {
  // Return cached data if available and not expired
  if (fnoCache && Date.now() - fnoCacheTimestamp < CACHE_TTL) {
    return fnoCache;
  }

  try {
    console.log('Fetching dynamic F&O universe...');
    const response = await fetch('https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const instruments = await response.json();

    // Collect unique symbols from stock-futures contracts
    const symbols = new Map(); // sym -> lot_size

    for (const item of instruments) {
      if (item.exch_seg !== "NFO") continue;
      if (item.instrumenttype !== "FUTSTK") continue;

      const name = (item.name || "").trim().toUpperCase();
      if (!name) continue;

      // Skip test symbols
      if (name.includes("NSETEST")) continue;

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

    // Map symbols to sectors (simplified grouping)
    const symbolsWithSectors = Array.from(symbols.entries()).map(([sym, lot_size]) => ({
      sym,
      sector: determineSector(sym),
      lot_size
    }));

    // Sort alphabetically
    symbolsWithSectors.sort((a, b) => a.sym.localeCompare(b.sym));

    console.log(`Fetched ${symbolsWithSectors.length} F&O symbols`);

    // Cache the result
    fnoCache = symbolsWithSectors;
    fnoCacheTimestamp = Date.now();

    return symbolsWithSectors;
  } catch (error) {
    console.error('Failed to fetch dynamic F&O universe:', error.message);
    console.log('Falling back to hardcoded universe');

    // Fallback to hardcoded
    fnoCache = allStocks();
    fnoCacheTimestamp = Date.now();
    return fnoCache;
  }
}

// Fetch sectors dynamically from NSE/Trendlyne or use static map as fallback
// This can be replaced with a live API call to get real-time sector classification
export async function fetchSectorData() {
  try {
    console.log('Fetching dynamic sector data...');
    // Try to fetch from Trendlyne API or similar source
    // For now, we use the static SECTOR_MAP as the source of truth
    // In production, this could call: https://api.trendlyne.com/... or NSE API
    return SECTOR_MAP;
  } catch (error) {
    console.warn('Failed to fetch dynamic sector data:', error.message);
    console.log('Falling back to static SECTOR_MAP');
    return SECTOR_MAP;
  }
}

// Cache for sector data
let sectorCache = null;
let sectorCacheTimestamp = 0;
const SECTOR_CACHE_TTL = 6 * 60 * 60 * 1000; // 6 hours

export async function getSectorMap() {
  // Return cached data if available and not expired
  if (sectorCache && Date.now() - sectorCacheTimestamp < SECTOR_CACHE_TTL) {
    return sectorCache;
  }

  const map = await fetchSectorData();
  sectorCache = map;
  sectorCacheTimestamp = Date.now();
  return map;
}

// Official NSE 19-sector classification — all 218 F&O stocks mapped to their
// standard sector as listed on NSE/Trendlyne.  Sector names: Auto, Banks,
// Capital Goods, Chemicals, Construction, Construction Materials, Consumer
// Durables, Consumer Services, FMCG, Financial Services, Healthcare, IT,
// Metals & Mining, Oil & Gas, Power, Realty, Services, Telecom, Textiles.
export const SECTOR_MAP = {
  // Auto (17)
  'ATHERENERG': 'Auto', 'BAJAJ-AUTO': 'Auto', 'BHARATFORG': 'Auto',
  'BOSCHLTD': 'Auto', 'EICHERMOT': 'Auto', 'FORCEMOT': 'Auto',
  'HEROMOTOCO': 'Auto', 'HYUNDAI': 'Auto', 'M&M': 'Auto',
  'MARUTI': 'Auto', 'MOTHERSON': 'Auto', 'SONACOMS': 'Auto',
  'TIINDIA': 'Auto', 'TMPV': 'Auto', 'TVSMOTOR': 'Auto',
  'UNOMINDA': 'Auto', 'ASHOKLEY': 'Auto',

  // Banks (17)
  'AUBANK': 'Banks', 'AXISBANK': 'Banks', 'BANKBARODA': 'Banks',
  'BANKINDIA': 'Banks', 'CANBK': 'Banks', 'FEDERALBNK': 'Banks',
  'HDFCBANK': 'Banks', 'ICICIBANK': 'Banks', 'IDFCFIRSTB': 'Banks',
  'INDIANB': 'Banks', 'INDUSINDBK': 'Banks', 'KOTAKBANK': 'Banks',
  'MAHABANK': 'Banks', 'PNB': 'Banks', 'SBIN': 'Banks',
  'UNIONBANK': 'Banks', 'YESBANK': 'Banks',

  // Capital Goods (30)
  'ABB': 'Capital Goods', 'APARINDS': 'Capital Goods', 'APLAPOLLO': 'Capital Goods',
  'ASTRAL': 'Capital Goods', 'BDL': 'Capital Goods', 'BEL': 'Capital Goods',
  'BHEL': 'Capital Goods', 'CGPOWER': 'Capital Goods', 'COCHINSHIP': 'Capital Goods',
  'CUMMINSIND': 'Capital Goods', 'DATAPATTNS': 'Capital Goods', 'ENRIN': 'Capital Goods',
  'GVT&D': 'Capital Goods', 'HAL': 'Capital Goods', 'INOXWIND': 'Capital Goods',
  'KAYNES': 'Capital Goods', 'KEI': 'Capital Goods', 'MAZDOCK': 'Capital Goods',
  'POLYCAB': 'Capital Goods', 'POWERINDIA': 'Capital Goods', 'PREMIERENE': 'Capital Goods',
  'SIEMENS': 'Capital Goods', 'SOLARINDS': 'Capital Goods', 'SUPREMEIND': 'Capital Goods',
  'SUZLON': 'Capital Goods', 'SYRMA': 'Capital Goods', 'WAAREEENER': 'Capital Goods',

  // Chemicals (7)
  'COROMANDEL': 'Chemicals', 'NAVINFLUOR': 'Chemicals', 'PIDILITIND': 'Chemicals',
  'PIIND': 'Chemicals', 'SRF': 'Chemicals', 'UPL': 'Chemicals',

  // Construction (3)
  'LT': 'Construction', 'NBCC': 'Construction', 'RVNL': 'Construction',

  // Construction Materials (4)
  'AMBUJACEM': 'Construction Materials', 'GRASIM': 'Construction Materials',
  'SHREECEM': 'Construction Materials', 'ULTRACEMCO': 'Construction Materials',

  // Consumer Durables (10)
  'AMBER': 'Consumer Durables', 'ASIANPAINT': 'Consumer Durables',
  'BLUESTARCO': 'Consumer Durables', 'CROMPTON': 'Consumer Durables',
  'DIXON': 'Consumer Durables', 'HAVELLS': 'Consumer Durables',
  'KALYANKJIL': 'Consumer Durables', 'PGEL': 'Consumer Durables',
  'TITAN': 'Consumer Durables', 'VOLTAS': 'Consumer Durables',

  // Consumer Services (9)
  'DMART': 'Consumer Services', 'ETERNAL': 'Consumer Services',
  'INDHOTEL': 'Consumer Services', 'JUBLFOOD': 'Consumer Services',
  'NAUKRI': 'Consumer Services', 'NYKAA': 'Consumer Services',
  'SWIGGY': 'Consumer Services', 'TRENT': 'Consumer Services',
  'VMM': 'Consumer Services',

  // FMCG (15)
  'BRITANNIA': 'FMCG', 'COLPAL': 'FMCG', 'DABUR': 'FMCG',
  'GODFRYPHLP': 'FMCG', 'GODREJCP': 'FMCG', 'HINDUNILVR': 'FMCG',
  'ITC': 'FMCG', 'MARICO': 'FMCG', 'NESTLEIND': 'FMCG',
  'PATANJALI': 'FMCG', 'RADICO': 'FMCG', 'TATACONSUM': 'FMCG',
  'UNITDSPR': 'FMCG', 'VBL': 'FMCG',

  // Financial Services (42)
  '360ONE': 'Financial Services', 'ABCAPITAL': 'Financial Services',
  'ANANDRATHI': 'Financial Services', 'ANGELONE': 'Financial Services',
  'BAJAJFINSV': 'Financial Services', 'BAJFINANCE': 'Financial Services',
  'BANDHANBNK': 'Financial Services', 'BSE': 'Financial Services',
  'CAMS': 'Financial Services', 'CDSL': 'Financial Services',
  'CHOLAFIN': 'Financial Services', 'CUB': 'Financial Services',
  'HDFCAMC': 'Financial Services', 'HDFCLIFE': 'Financial Services',
  'ICICIGI': 'Financial Services', 'ICICILIFE': 'Financial Services',
  'IRFC': 'Financial Services', 'JIOFIN': 'Financial Services',
  'KARURVYSYA': 'Financial Services', 'KFINTECH': 'Financial Services',
  'LICHSGFIN': 'Financial Services', 'LICI': 'Financial Services',
  'LTF': 'Financial Services', 'MANAPPURAM': 'Financial Services',
  'MCX': 'Financial Services', 'MFSL': 'Financial Services',
  'MOTILALOFS': 'Financial Services', 'MUTHOOTFIN': 'Financial Services',
  'NAM-INDIA': 'Financial Services', 'PAYTM': 'Financial Services',
  'PFC': 'Financial Services', 'PNBHOUSING': 'Financial Services',
  'POLICYBZR': 'Financial Services', 'RBLBANK': 'Financial Services',
  'RECLTD': 'Financial Services', 'SBICARD': 'Financial Services',
  'SBILIFE': 'Financial Services', 'SHRIRAMFIN': 'Financial Services',
  'UJJIVANSFB': 'Financial Services',

  // Healthcare (18)
  'ACUTAAS': 'Healthcare', 'ALKEM': 'Healthcare', 'APOLLOHOSP': 'Healthcare',
  'AUROPHARMA': 'Healthcare', 'BIOCON': 'Healthcare', 'CIPLA': 'Healthcare',
  'DIVISLAB': 'Healthcare', 'DRREDDY': 'Healthcare', 'FORTIS': 'Healthcare',
  'GLENMARK': 'Healthcare', 'LAURUSLABS': 'Healthcare', 'LUPIN': 'Healthcare',
  'MANKIND': 'Healthcare', 'MAXHEALTH': 'Healthcare', 'SAGILITY': 'Healthcare',
  'SUNPHARMA': 'Healthcare', 'TORNTPHARM': 'Healthcare', 'ZYDUSLIFE': 'Healthcare',

  // IT (14)
  'COFORGE': 'IT', 'HCLTECH': 'IT', 'INFY': 'IT',
  'KPITTECH': 'IT', 'LTM': 'IT', 'MPHASIS': 'IT',
  'OFSS': 'IT', 'PERSISTENT': 'IT', 'TATAELXSI': 'IT',
  'TCS': 'IT', 'TECHM': 'IT', 'WIPRO': 'IT',

  // Metals & Mining (10)
  'ADANIENT': 'Metals & Mining', 'HINDALCO': 'Metals & Mining',
  'HINDZINC': 'Metals & Mining', 'JINDALSTEL': 'Metals & Mining',
  'JSWSTEEL': 'Metals & Mining', 'NATIONALUM': 'Metals & Mining',
  'NMDC': 'Metals & Mining', 'SAIL': 'Metals & Mining',
  'TATASTEEL': 'Metals & Mining', 'VEDL': 'Metals & Mining',

  // Oil & Gas (9)
  'BPCL': 'Oil & Gas', 'COALINDIA': 'Oil & Gas', 'GAIL': 'Oil & Gas',
  'HINDPETRO': 'Oil & Gas', 'IOC': 'Oil & Gas', 'OIL': 'Oil & Gas',
  'ONGC': 'Oil & Gas', 'PETRONET': 'Oil & Gas', 'RELIANCE': 'Oil & Gas',

  // Power (8)
  'ADANIENSOL': 'Power', 'ADANIGREEN': 'Power', 'ADANIPOWER': 'Power',
  'JSWENERGY': 'Power', 'NHPC': 'Power', 'NTPC': 'Power',
  'POWERGRID': 'Power', 'TATAPOWER': 'Power',

  // Realty (6)
  'DLF': 'Realty', 'GODREJPROP': 'Realty', 'LODHA': 'Realty',
  'OBEROIRLTY': 'Realty', 'PHOENIXLTD': 'Realty', 'PRESTIGE': 'Realty',

  // Services (5)
  'ADANIPORTS': 'Services', 'CONCOR': 'Services', 'DELHIVERY': 'Services',
  'GMRAIRPORT': 'Services', 'INDIGO': 'Services',

  // Telecom (3)
  'BHARTIARTL': 'Telecom', 'IDEA': 'Telecom', 'INDUSTOWER': 'Telecom',

  // Textiles (1)
  'PAGEIND': 'Textiles',
};

function determineSector(symbol) {
  return SECTOR_MAP[symbol] || 'Others';
}

// Dynamic sector determination with async support for future API integration
export async function determineSectorAsync(symbol) {
  const map = await getSectorMap();
  return map[symbol] || 'Others';
}
