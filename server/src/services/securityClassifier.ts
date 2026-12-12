import type { Currency, HoldingAssetClass, HoldingGeography } from '@shared/types/finance';

export interface SecurityClassification {
  assetClass: HoldingAssetClass;
  sector: string;
  geography: HoldingGeography;
}

interface KnownSecurityEntry {
  assetClass: HoldingAssetClass;
  sector: string;
  geography?: HoldingGeography;
}

const KNOWN_SECURITIES: Record<string, KnownSecurityEntry> = {
  // Cash / High-Interest / T-Bill ETFs
  'CASH.TO': { assetClass: 'cash_equiv', sector: 'High Interest Cash', geography: 'Canada' },
  'CBIL.TO': { assetClass: 'cash_equiv', sector: 'T-Bill / Money Market', geography: 'Canada' },
  'PSA.TO': { assetClass: 'cash_equiv', sector: 'High Interest Cash', geography: 'Canada' },
  'CSAV.TO': { assetClass: 'cash_equiv', sector: 'High Interest Cash', geography: 'Canada' },
  'HSAV.TO': { assetClass: 'cash_equiv', sector: 'High Interest Cash', geography: 'Canada' },
  'ZMMK.TO': { assetClass: 'cash_equiv', sector: 'T-Bill / Money Market', geography: 'Canada' },
  'SGOV': { assetClass: 'cash_equiv', sector: 'T-Bill / Money Market', geography: 'US' },
  'BIL': { assetClass: 'cash_equiv', sector: 'T-Bill / Money Market', geography: 'US' },

  // All-in-one / Broad Market ETFs
  'XEQT.TO': { assetClass: 'equity', sector: 'Global Equity ETF', geography: 'Global' },
  'VEQT.TO': { assetClass: 'equity', sector: 'Global Equity ETF', geography: 'Global' },
  'ZEQT.TO': { assetClass: 'equity', sector: 'Global Equity ETF', geography: 'Global' },
  'FEQT.TO': { assetClass: 'equity', sector: 'Global Equity ETF', geography: 'Global' },
  'XGRO.TO': { assetClass: 'equity', sector: 'Balanced Growth ETF', geography: 'Global' },
  'VGRO.TO': { assetClass: 'equity', sector: 'Balanced Growth ETF', geography: 'Global' },
  'ZGRO.TO': { assetClass: 'equity', sector: 'Balanced Growth ETF', geography: 'Global' },
  'XBAL.TO': { assetClass: 'equity', sector: 'Balanced ETF', geography: 'Global' },
  'VBAL.TO': { assetClass: 'equity', sector: 'Balanced ETF', geography: 'Global' },
  'VT': { assetClass: 'equity', sector: 'Global Equity ETF', geography: 'Global' },
  'XAW.TO': { assetClass: 'equity', sector: 'Global Ex-Canada ETF', geography: 'Global' },
  'VXC.TO': { assetClass: 'equity', sector: 'Global Ex-Canada ETF', geography: 'Global' },

  // US Equity ETFs
  'VFV.TO': { assetClass: 'equity', sector: 'US Equity ETF', geography: 'US' },
  'VSP.TO': { assetClass: 'equity', sector: 'US Equity ETF (Hedged)', geography: 'US' },
  'ZSP.TO': { assetClass: 'equity', sector: 'US Equity ETF', geography: 'US' },
  'XUS.TO': { assetClass: 'equity', sector: 'US Equity ETF', geography: 'US' },
  'XSP.TO': { assetClass: 'equity', sector: 'US Equity ETF (Hedged)', geography: 'US' },
  'VUN.TO': { assetClass: 'equity', sector: 'US Total Market ETF', geography: 'US' },
  'XUU.TO': { assetClass: 'equity', sector: 'US Total Market ETF', geography: 'US' },
  'QQC.TO': { assetClass: 'equity', sector: 'US Tech / Nasdaq ETF', geography: 'US' },
  'ZQQ.TO': { assetClass: 'equity', sector: 'US Tech / Nasdaq ETF', geography: 'US' },
  'XQQ.TO': { assetClass: 'equity', sector: 'US Tech / Nasdaq ETF', geography: 'US' },
  'TEC.TO': { assetClass: 'equity', sector: 'Technology ETF', geography: 'Global' },
  'VOO': { assetClass: 'equity', sector: 'US Equity ETF', geography: 'US' },
  'SPY': { assetClass: 'equity', sector: 'US Equity ETF', geography: 'US' },
  'IVV': { assetClass: 'equity', sector: 'US Equity ETF', geography: 'US' },
  'VTI': { assetClass: 'equity', sector: 'US Total Market ETF', geography: 'US' },
  'QQQ': { assetClass: 'equity', sector: 'US Tech / Nasdaq ETF', geography: 'US' },
  'QQQM': { assetClass: 'equity', sector: 'US Tech / Nasdaq ETF', geography: 'US' },
  'SCHD': { assetClass: 'equity', sector: 'US Dividend ETF', geography: 'US' },

  // Canadian Equity & Dividend ETFs
  'VCN.TO': { assetClass: 'equity', sector: 'Canadian Equity ETF', geography: 'Canada' },
  'XIC.TO': { assetClass: 'equity', sector: 'Canadian Equity ETF', geography: 'Canada' },
  'XIU.TO': { assetClass: 'equity', sector: 'Canadian Large Cap ETF', geography: 'Canada' },
  'ZCN.TO': { assetClass: 'equity', sector: 'Canadian Equity ETF', geography: 'Canada' },
  'VDY.TO': { assetClass: 'equity', sector: 'Canadian Dividend ETF', geography: 'Canada' },
  'XEI.TO': { assetClass: 'equity', sector: 'Canadian Dividend ETF', geography: 'Canada' },
  'CDZ.TO': { assetClass: 'equity', sector: 'Canadian Dividend ETF', geography: 'Canada' },
  'ZDV.TO': { assetClass: 'equity', sector: 'Canadian Dividend ETF', geography: 'Canada' },
  'ZEB.TO': { assetClass: 'equity', sector: 'Canadian Banks ETF', geography: 'Canada' },
  'XFN.TO': { assetClass: 'equity', sector: 'Canadian Financials ETF', geography: 'Canada' },
  'ZWC.TO': { assetClass: 'equity', sector: 'Covered Call ETF', geography: 'Canada' },
  'HDIV.TO': { assetClass: 'equity', sector: 'Covered Call ETF', geography: 'Canada' },
  'HYLD.TO': { assetClass: 'equity', sector: 'Covered Call ETF', geography: 'US' },

  // International ETFs
  'VIU.TO': { assetClass: 'equity', sector: 'International Equity ETF', geography: 'Global' },
  'XEF.TO': { assetClass: 'equity', sector: 'International Equity ETF', geography: 'Global' },
  'VEE.TO': { assetClass: 'equity', sector: 'Emerging Markets ETF', geography: 'Global' },
  'XEC.TO': { assetClass: 'equity', sector: 'Emerging Markets ETF', geography: 'Global' },
  'VXUS': { assetClass: 'equity', sector: 'International Equity ETF', geography: 'Global' },

  // Fixed Income / Bonds
  'VAB.TO': { assetClass: 'fixed_income', sector: 'Canadian Aggregate Bonds', geography: 'Canada' },
  'ZAG.TO': { assetClass: 'fixed_income', sector: 'Canadian Aggregate Bonds', geography: 'Canada' },
  'XBB.TO': { assetClass: 'fixed_income', sector: 'Canadian Aggregate Bonds', geography: 'Canada' },
  'VSB.TO': { assetClass: 'fixed_income', sector: 'Short-Term Bonds', geography: 'Canada' },
  'BND': { assetClass: 'fixed_income', sector: 'US Aggregate Bonds', geography: 'US' },
  'TLT': { assetClass: 'fixed_income', sector: 'US Long-Term Treasury', geography: 'US' },

  // REITs
  'XRE.TO': { assetClass: 'reit', sector: 'Real Estate (REIT)', geography: 'Canada' },
  'ZRE.TO': { assetClass: 'reit', sector: 'Real Estate (REIT)', geography: 'Canada' },
  'VRE.TO': { assetClass: 'reit', sector: 'Real Estate (REIT)', geography: 'Canada' },
  'CAR.UN': { assetClass: 'reit', sector: 'Residential REIT', geography: 'Canada' },
  'REI.UN': { assetClass: 'reit', sector: 'Retail REIT', geography: 'Canada' },
  'SRU.UN': { assetClass: 'reit', sector: 'Retail REIT', geography: 'Canada' },
  'GRT.UN': { assetClass: 'reit', sector: 'Industrial REIT', geography: 'Canada' },

  // Crypto ETFs
  'BTCX-B.TO': { assetClass: 'crypto', sector: 'Cryptocurrency (Bitcoin)', geography: 'Global' },
  'BTCC-B.TO': { assetClass: 'crypto', sector: 'Cryptocurrency (Bitcoin)', geography: 'Global' },
  'ETHX-B.TO': { assetClass: 'crypto', sector: 'Cryptocurrency (Ethereum)', geography: 'Global' },
  'IBIT': { assetClass: 'crypto', sector: 'Cryptocurrency (Bitcoin)', geography: 'Global' },

  // Major Canadian Stocks
  'RY.TO': { assetClass: 'equity', sector: 'Financials', geography: 'Canada' },
  'TD.TO': { assetClass: 'equity', sector: 'Financials', geography: 'Canada' },
  'BMO.TO': { assetClass: 'equity', sector: 'Financials', geography: 'Canada' },
  'BNS.TO': { assetClass: 'equity', sector: 'Financials', geography: 'Canada' },
  'CM.TO': { assetClass: 'equity', sector: 'Financials', geography: 'Canada' },
  'NA.TO': { assetClass: 'equity', sector: 'Financials', geography: 'Canada' },
  'EQB.TO': { assetClass: 'equity', sector: 'Financials', geography: 'Canada' },
  'MFC.TO': { assetClass: 'equity', sector: 'Financials', geography: 'Canada' },
  'SLF.TO': { assetClass: 'equity', sector: 'Financials', geography: 'Canada' },
  'IFC.TO': { assetClass: 'equity', sector: 'Financials', geography: 'Canada' },
  'BN.TO': { assetClass: 'equity', sector: 'Financials', geography: 'Canada' },
  'ENB.TO': { assetClass: 'equity', sector: 'Energy', geography: 'Canada' },
  'TRP.TO': { assetClass: 'equity', sector: 'Energy', geography: 'Canada' },
  'CNQ.TO': { assetClass: 'equity', sector: 'Energy', geography: 'Canada' },
  'SU.TO': { assetClass: 'equity', sector: 'Energy', geography: 'Canada' },
  'CVE.TO': { assetClass: 'equity', sector: 'Energy', geography: 'Canada' },
  'BCE.TO': { assetClass: 'equity', sector: 'Communication Services', geography: 'Canada' },
  'T.TO': { assetClass: 'equity', sector: 'Communication Services', geography: 'Canada' },
  'RCI-B.TO': { assetClass: 'equity', sector: 'Communication Services', geography: 'Canada' },
  'FTS.TO': { assetClass: 'equity', sector: 'Utilities', geography: 'Canada' },
  'EMA.TO': { assetClass: 'equity', sector: 'Utilities', geography: 'Canada' },
  'H.TO': { assetClass: 'equity', sector: 'Utilities', geography: 'Canada' },
  'CNR.TO': { assetClass: 'equity', sector: 'Industrials', geography: 'Canada' },
  'CP.TO': { assetClass: 'equity', sector: 'Industrials', geography: 'Canada' },
  'WCN.TO': { assetClass: 'equity', sector: 'Industrials', geography: 'Canada' },
  'ATD.TO': { assetClass: 'equity', sector: 'Consumer Staples', geography: 'Canada' },
  'L.TO': { assetClass: 'equity', sector: 'Consumer Staples', geography: 'Canada' },
  'DOL.TO': { assetClass: 'equity', sector: 'Consumer Discretionary', geography: 'Canada' },
  'SHOP.TO': { assetClass: 'equity', sector: 'Technology', geography: 'Canada' },
  'CSU.TO': { assetClass: 'equity', sector: 'Technology', geography: 'Canada' },
  'NTR.TO': { assetClass: 'equity', sector: 'Materials', geography: 'Canada' },
  'ABX.TO': { assetClass: 'equity', sector: 'Materials', geography: 'Canada' },

  // Major US Stocks
  'AAPL': { assetClass: 'equity', sector: 'Technology', geography: 'US' },
  'MSFT': { assetClass: 'equity', sector: 'Technology', geography: 'US' },
  'NVDA': { assetClass: 'equity', sector: 'Technology', geography: 'US' },
  'GOOGL': { assetClass: 'equity', sector: 'Communication Services', geography: 'US' },
  'GOOG': { assetClass: 'equity', sector: 'Communication Services', geography: 'US' },
  'META': { assetClass: 'equity', sector: 'Communication Services', geography: 'US' },
  'AMZN': { assetClass: 'equity', sector: 'Consumer Discretionary', geography: 'US' },
  'TSLA': { assetClass: 'equity', sector: 'Consumer Discretionary', geography: 'US' },
  'BRK.B': { assetClass: 'equity', sector: 'Financials', geography: 'US' },
  'JPM': { assetClass: 'equity', sector: 'Financials', geography: 'US' },
  'V': { assetClass: 'equity', sector: 'Financials', geography: 'US' },
  'MA': { assetClass: 'equity', sector: 'Financials', geography: 'US' },
  'JNJ': { assetClass: 'equity', sector: 'Healthcare', geography: 'US' },
  'UNH': { assetClass: 'equity', sector: 'Healthcare', geography: 'US' },
  'LLY': { assetClass: 'equity', sector: 'Healthcare', geography: 'US' },
  'COST': { assetClass: 'equity', sector: 'Consumer Staples', geography: 'US' },
  'WMT': { assetClass: 'equity', sector: 'Consumer Staples', geography: 'US' },
  'XOM': { assetClass: 'equity', sector: 'Energy', geography: 'US' },
  'AMD': { assetClass: 'equity', sector: 'Technology', geography: 'US' },
  'NFLX': { assetClass: 'equity', sector: 'Communication Services', geography: 'US' },
};

function inferGeographyDefault(symbol: string, currency: Currency): HoldingGeography {
  const sym = symbol.toUpperCase();
  if (sym.endsWith('.TO') || sym.endsWith('.V') || sym.endsWith('.NE') || sym.endsWith('.CN')) {
    return 'Canada';
  }
  return currency === 'USD' ? 'US' : 'Canada';
}

export function classifySecurity(
  symbol: string,
  name: string,
  currency: Currency,
  typeCode: string | null = null,
): SecurityClassification {
  const sym = symbol.trim().toUpperCase();
  const baseGeo = inferGeographyDefault(sym, currency);

  const exact = KNOWN_SECURITIES[sym];
  if (exact) {
    return {
      assetClass: exact.assetClass,
      sector: exact.sector,
      geography: exact.geography ?? baseGeo,
    };
  }

  const hay = `${sym} ${name}`.toUpperCase();

  if (
    typeCode === 'crypto' ||
    /\b(BITCOIN|ETHEREUM|CRYPTO|SOLANA)\b/.test(hay)
  ) {
    return { assetClass: 'crypto', sector: 'Cryptocurrency', geography: 'Global' };
  }

  if (
    /\b(HIGH INTEREST|SAVINGS ETF|MONEY MARKET|T-BILL|TREASURY BILL|CASH ETF|ULTRA SHORT)\b/.test(
      hay,
    )
  ) {
    return { assetClass: 'cash_equiv', sector: 'High Interest Cash', geography: baseGeo };
  }

  if (
    typeCode === 'bnd' ||
    typeCode === 'bond' ||
    /\b(BOND|FIXED INCOME|AGGREGATE|TREASURY|DEBENTURE|CORP BOND)\b/.test(hay)
  ) {
    return { assetClass: 'fixed_income', sector: 'Fixed Income', geography: baseGeo };
  }

  if (
    sym.endsWith('.UN') ||
    typeCode === 'reit' ||
    /\b(REIT|REAL ESTATE|PROPERTIES)\b/.test(hay)
  ) {
    return { assetClass: 'reit', sector: 'Real Estate (REIT)', geography: baseGeo };
  }

  if (/\b(BANK|FINANCIAL|INSURANCE|CAPITAL|ASSET MANAGEMENT|BANCORP)\b/.test(hay)) {
    return { assetClass: 'equity', sector: 'Financials', geography: baseGeo };
  }
  if (/\b(TECH|SOFTWARE|SEMICONDUCTOR|CLOUD|CYBER|AI|NASDAQ|QQQ)\b/.test(hay)) {
    return { assetClass: 'equity', sector: 'Technology', geography: baseGeo };
  }
  if (/\b(ENERGY|OIL|GAS|PIPELINE|PETROLEUM|LNG)\b/.test(hay)) {
    return { assetClass: 'equity', sector: 'Energy', geography: baseGeo };
  }
  if (/\b(UTILITY|UTILITIES|HYDRO|POWER|ELECTRIC|WATER)\b/.test(hay)) {
    return { assetClass: 'equity', sector: 'Utilities', geography: baseGeo };
  }
  if (/\b(TELECOM|WIRELESS|COMMUNICATIONS|MEDIA|BROADCAST)\b/.test(hay)) {
    return { assetClass: 'equity', sector: 'Communication Services', geography: baseGeo };
  }
  if (/\b(HEALTH|PHARMA|BIOTECH|MEDICAL)\b/.test(hay)) {
    return { assetClass: 'equity', sector: 'Healthcare', geography: baseGeo };
  }
  if (/\b(GOLD|SILVER|MINING|MINERALS|METALS|MATERIALS|LUMBER|CHEMICAL)\b/.test(hay)) {
    return { assetClass: 'equity', sector: 'Materials', geography: baseGeo };
  }
  if (/\b(RAIL|RAILWAY|AIRLINE|AEROSPACE|DEFENSE|INDUSTRIAL|LOGISTICS|TRANSPORT)\b/.test(hay)) {
    return { assetClass: 'equity', sector: 'Industrials', geography: baseGeo };
  }
  if (/\b(GROCERY|FOOD|BEVERAGE|RETAIL|STAPLES|PHARMACY)\b/.test(hay)) {
    return { assetClass: 'equity', sector: 'Consumer Staples', geography: baseGeo };
  }
  if (/\b(ALL-EQUITY|ALL EQUITY|GLOBAL|WORLD|ACWI)\b/.test(hay)) {
    return { assetClass: 'equity', sector: 'Global Equity ETF', geography: 'Global' };
  }
  if (/\b(S&P\s*500|US EQUITY|U\.S\. EQUITY|TOTAL STOCK)\b/.test(hay)) {
    return { assetClass: 'equity', sector: 'US Equity ETF', geography: 'US' };
  }
  if (/\b(S&P\/TSX|TSX|CANADIAN EQUITY|CANADA)\b/.test(hay) && /\b(ETF|INDEX)\b/.test(hay)) {
    return { assetClass: 'equity', sector: 'Canadian Equity ETF', geography: 'Canada' };
  }
  if (/\b(DIVIDEND|COVERED CALL|INCOME ETF)\b/.test(hay)) {
    return { assetClass: 'equity', sector: 'Dividend & Income ETF', geography: baseGeo };
  }
  if (/\b(ETF|INDEX|ISHARES|VANGUARD|BMO|HORIZONS|GLOBAL X|PURPOSE|TD\s+ETF)\b/.test(hay)) {
    return { assetClass: 'equity', sector: 'Broad Market ETF', geography: baseGeo };
  }

  return {
    assetClass: 'equity',
    sector: baseGeo === 'US' ? 'US Equities' : 'Canadian Equities',
    geography: baseGeo,
  };
}
