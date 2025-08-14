'use client';

import { useEffect, useState, useCallback } from 'react';
import './globals.css';

interface BankData {
  name: string;
  deposits: number;
  assets: number;
  loans: number;
  reportDate?: string;
  city?: string;
  state?: string;
  rank?: number;
  change?: {
    percent: number;
    direction: 'up' | 'down' | 'neutral';
  };
  isAave?: boolean;
  rawData?: any;
}

interface AaveData {
  name: string;
  deposits: number;
  assets: number;
  loans: number;
  isAave: boolean;
}

const CONFIG = {
  UPDATE_INTERVAL: 5 * 60 * 1000, // 5 minutes
  MAX_RETRIES: 2,
  RETRY_DELAY: 1000,
  TOP_BANKS_LIMIT: 100
};

export default function Home() {
  const [currentMetric, setCurrentMetric] = useState<'deposits' | 'assets' | 'loans'>('deposits');
  const [autoRefreshEnabled, setAutoRefreshEnabled] = useState(true);
  const [lastUpdateTime, setLastUpdateTime] = useState<Date | null>(null);
  const [cachedData, setCachedData] = useState<BankData[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const formatCurrency = (amount: number): string => {
    if (amount >= 1e12) {
      return `$${(amount / 1e12).toFixed(1)}T`;
    } else if (amount >= 1e9) {
      return `$${(amount / 1e9).toFixed(1)}B`;
    } else if (amount >= 1e6) {
      return `$${(amount / 1e6).toFixed(1)}M`;
    } else {
      return `$${amount.toLocaleString()}`;
    }
  };

  const processAaveData = (rawData: any): AaveData => {
    console.log('Processing AAVE data:', rawData);
    
    let tvl = 0;
    
    // Use the correct AAVE TVL calculation - sum non-borrowed chain TVLs
    if (rawData.currentChainTvls) {
      // Sum all non-borrowed chain TVLs to get total current TVL
      tvl = Object.entries(rawData.currentChainTvls)
        .filter(([key, value]) => !key.includes('-borrowed') && typeof value === 'number')
        .reduce((sum, [key, value]) => sum + (value as number), 0);
      
      console.log('✅ Fresh AAVE TVL calculated from non-borrowed chains:', tvl);
      
      // If we didn't get a value, try fallback methods
      if (tvl === 0) {
        console.log('No non-borrowed TVL found, trying fallback...');
        if (rawData.currentChainTvls.ethereum) {
          tvl = rawData.currentChainTvls.ethereum;
          console.log('Using Ethereum TVL as fallback:', tvl);
        }
      }
    } else if (rawData.tvl && Array.isArray(rawData.tvl)) {
      const latest = rawData.tvl[rawData.tvl.length - 1];
      tvl = latest?.totalLiquidityUSD || latest?.tvl || 0;
    } else if (rawData.tvl && typeof rawData.tvl === 'number') {
      tvl = rawData.tvl;
    } else if (typeof rawData === 'number') {
      tvl = rawData;
    } else if (rawData.totalValueLockedUSD) {
      tvl = rawData.totalValueLockedUSD;
    } else {
      throw new Error(`Unable to parse AAVE TVL from response structure: ${JSON.stringify(Object.keys(rawData))}`);
    }

    // TVL should already be in USD, no need for conversion
    const tvlUSD = tvl;

    console.log(`💰 AAVE TVL processed: $${tvlUSD.toLocaleString()}`);

    return {
      name: 'AAVE',
      deposits: tvlUSD,
      assets: tvlUSD,
      loans: tvlUSD * 0.7, // Estimate loans as 70% of TVL
      isAave: true
    };
  };

  const processBankData = (rawBankData: any[]): BankData[] => {
    console.log(`📊 Processing ${rawBankData.length} raw bank records...`);
    
    const bankMap = new Map();
    let processedCount = 0;
    let skippedCount = 0;

    console.log('🏦 Processing bank records...');
    
    rawBankData.forEach(record => {
      const bank = record.data || record;
      
      const name = bank.NAMEFULL || bank.NAME;
      const asset = bank.ASSET;
      const reportDate = bank.RISDATE || bank.REPDTE;
      
      if (name && asset && reportDate) {
        const bankName = name.trim();
        const parsedDate = parseInt(reportDate.toString()) || 0;
        
        if (!bankMap.has(bankName) || parseInt((bankMap.get(bankName).RISDATE || bankMap.get(bankName).REPDTE).toString()) < parsedDate) {
          bankMap.set(bankName, bank);
          processedCount++;
        }
      } else {
        skippedCount++;
      }
    });

    console.log(`✅ Processed: ${processedCount}, ❌ Skipped: ${skippedCount} bank records`);

    const uniqueBanks = Array.from(bankMap.values())
      .filter(bank => bank.ASSET > 10000000)
      .sort((a, b) => (b.ASSET || 0) - (a.ASSET || 0))
      .slice(0, 100)
      .map(bank => ({
        name: bank.NAMEFULL || bank.NAME || 'Unknown Bank',
        deposits: (bank.DEPDOM || bank.DEP || bank.ASSET * 0.8) * 1000,
        assets: (bank.ASSET || 0) * 1000,
        loans: (bank.LNLSNET || bank.ASSET * 0.6) * 1000,
        reportDate: bank.RISDATE || bank.REPDTE,
        city: bank.CITY,
        state: bank.STALP,
        rawData: bank
      }));

    console.log(`🏦 Final processed banks: ${uniqueBanks.length}`);
    
    if (uniqueBanks.length === 0) {
      throw new Error('No valid bank data found. The FDIC API response may have changed format.');
    }
    
    return uniqueBanks;
  };

  const combineData = (aaveData: AaveData, bankData: BankData[]): BankData[] => {
    const allData = [...bankData];
    allData.push({ ...aaveData, isAave: true } as BankData);

    allData.sort((a, b) => b[currentMetric] - a[currentMetric]);

    return allData.map((item, index) => ({
      ...item,
      rank: index + 1,
      change: {
        percent: 0,
        direction: 'neutral' as const
      }
    }));
  };

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      
      const [aaveResponse, bankResponse] = await Promise.allSettled([
        fetch('/api/aave'),
        fetch('/api/banks')
      ]);

      if (aaveResponse.status === 'rejected' || bankResponse.status === 'rejected') {
        throw new Error('Failed to fetch required data from APIs');
      }

      const aaveData = await aaveResponse.value.json();
      const bankDataRaw = await bankResponse.value.json();

      if (aaveData.error || bankDataRaw.error) {
        throw new Error(aaveData.error || bankDataRaw.error);
      }

      const processedAave = processAaveData(aaveData);
      const bankData = bankDataRaw.data && Array.isArray(bankDataRaw.data) ? bankDataRaw.data : Array.isArray(bankDataRaw) ? bankDataRaw : [];
      const processedBanks = processBankData(bankData);

      const combinedData = combineData(processedAave, processedBanks);

      setCachedData(combinedData);
      setLastUpdateTime(new Date());
      
    } catch (error: any) {
      console.error('Error loading data:', error);
      setError(error.message || 'Failed to load real-time data');
    } finally {
      setLoading(false);
    }
  }, [currentMetric]);

  const scrollToAave = () => {
    const aaveRow = document.getElementById('aave-row');
    if (aaveRow) {
      aaveRow.scrollIntoView({
        behavior: 'smooth',
        block: 'center'
      });
      
      aaveRow.style.animation = 'pulse-highlight 2s ease-in-out';
      setTimeout(() => {
        aaveRow.style.animation = '';
      }, 2000);
    } else {
      alert('AAVE is not currently visible in the table. It may be ranked outside the top 50.');
    }
  };

  const updateMetricHeader = (metric: string) => {
    const metricNames: Record<string, string> = {
      deposits: 'Deposits',
      assets: 'Total Assets',
      loans: 'Total Loans'
    };
    return metricNames[metric];
  };

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    if (!autoRefreshEnabled) return;

    const interval = setInterval(() => {
      loadData();
    }, CONFIG.UPDATE_INTERVAL);

    return () => clearInterval(interval);
  }, [autoRefreshEnabled, loadData]);

  const aaveIndex = cachedData ? cachedData.findIndex(item => item.isAave) : -1;
  const topItems = cachedData ? cachedData.slice(0, 50) : [];

  return (
    <div className="container">
      <header className="header">
        <div className="logo-section">
          <div className="aave-logo">
            <img src="/aave-brand-assets/Logo/Logo-light.svg" alt="AAVE" className="aave-logo-img" />
          </div>
        </div>
        <h1 className="main-title">Aave vs Banks</h1>
        <p className="subtitle">Aave breaks into the top 40 U.S. banks by size.</p>
        <div className="last-updated">
          Last updated: <span>{lastUpdateTime ? lastUpdateTime.toLocaleTimeString() : 'Loading...'}</span>
        </div>
      </header>

      <main className="main-content">
        <div className="controls">
          <div className="metric-selector">
            <label htmlFor="metricSelect">Metric:</label>
            <select 
              id="metricSelect" 
              value={currentMetric} 
              onChange={(e) => setCurrentMetric(e.target.value as 'deposits' | 'assets' | 'loans')}
            >
              <option value="deposits">Deposits</option>
              <option value="assets">Total Assets</option>
              <option value="loans">Total Loans</option>
            </select>
          </div>
          <div className="refresh-controls">
            {aaveIndex !== -1 && aaveIndex < 50 && (
              <button 
                onClick={scrollToAave}
                className="scroll-to-aave-btn"
              >
                📍 AAVE (Rank #{aaveIndex + 1})
              </button>
            )}
            <button onClick={loadData} className="refresh-btn" disabled={loading}>
              🔄 Refresh Data
            </button>
          </div>
        </div>

        {/* AAVE Highlight Section */}
        {cachedData && !loading && !error && (() => {
          const aaveData = cachedData.find(item => item.isAave);
          return aaveData ? (
            <div className="aave-highlight-section">
              <div className="aave-highlight-title">
                <div className="aave-mini-logo">
                  <img src="/aave-brand-assets/Logo/Logomark-light.svg" alt="AAVE" className="aave-mini-logo-img" />
                </div>
                AAVE Protocol Performance
                <span className="aave-rank-badge">Rank #{aaveData.rank}</span>
              </div>
              <div className="aave-highlight-content">
                <div className="aave-metric-card">
                  <div className="aave-metric-label">Deposits</div>
                  <div className="aave-metric-value">{formatCurrency(aaveData.deposits)}</div>
                </div>
                <div className="aave-metric-card">
                  <div className="aave-metric-label">Total Assets</div>
                  <div className="aave-metric-value">{formatCurrency(aaveData.assets)}</div>
                </div>
                <div className="aave-metric-card">
                  <div className="aave-metric-label">Total Loans</div>
                  <div className="aave-metric-value">{formatCurrency(aaveData.loans)}</div>
                </div>
                <div className="aave-metric-card">
                  <div className="aave-metric-label">Current Metric</div>
                  <div className="aave-metric-value">{formatCurrency(aaveData[currentMetric])}</div>
                </div>
              </div>
            </div>
          ) : null;
        })()}

        <div className="table-container">
          <div className="table-wrapper">
            <div className="mobile-table-controls">
              <div className="mobile-scroll-hint">
                👈 Scroll horizontally to see all data
              </div>
            </div>
            <table className="comparison-table">
            <thead>
              <tr>
                <th>Rank</th>
                <th>Name</th>
                <th>{updateMetricHeader(currentMetric)}</th>
                <th>Location</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr className="loading-row">
                  <td colSpan={4}>
                    <div className="loading-spinner"></div>
                    Loading real-time data...
                  </td>
                </tr>
              ) : error ? (
                <tr className="error-row">
                  <td colSpan={4} style={{ textAlign: 'center', padding: '3rem 1.5rem', color: '#F87171' }}>
                    <div style={{ marginBottom: '1rem', fontSize: '1.2rem' }}>⚠️ Unable to Load Real-Time Data</div>
                    <div style={{ fontSize: '0.875rem', opacity: 0.9, marginBottom: '1rem', fontWeight: 500 }}>
                      Please check your internet connection and try refreshing the page.
                    </div>
                    <div style={{ fontSize: '0.75rem', opacity: 0.7, marginBottom: '1rem' }}>{error}</div>
                    <button 
                      onClick={loadData} 
                      style={{ 
                        marginTop: '1.5rem', 
                        padding: '0.5rem 1rem', 
                        background: 'rgba(255,255,255,0.1)', 
                        border: '1px solid rgba(255,255,255,0.3)', 
                        color: 'white', 
                        borderRadius: '6px', 
                        cursor: 'pointer' 
                      }}
                    >
                      🔄 Try Again
                    </button>
                  </td>
                </tr>
              ) : (
                topItems.map((item) => (
                  <tr 
                    key={item.name + item.rank} 
                    className={item.isAave ? 'aave-row' : ''}
                    id={item.isAave ? 'aave-row' : undefined}
                  >
                    <td className="rank-cell">{item.rank}</td>
                    <td className={`name-cell ${item.isAave ? 'aave' : ''}`}>
                      {item.isAave ? (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                          <div className="aave-mini-logo">
                            <img src="/aave-brand-assets/Logo/Logomark-light.svg" alt="AAVE" className="aave-mini-logo-img" />
                          </div>
                          <span>{item.name || 'AAVE'}</span>
                        </div>
                      ) : (
                        item.name || 'Unknown Bank'
                      )}
                    </td>
                    <td className="metric-cell">{formatCurrency(item[currentMetric] || 0)}</td>
                    <td className="location-cell">
                      {item.isAave ? 'Global Protocol' : `${item.city || ''}, ${item.state || ''}`.trim().replace(/^,|,$/, '') || 'N/A'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
            </table>
          </div>
        </div>

        <div className="data-sources">
          <p className="source-text">
            Sources: 
            <a href="https://defillama.com/protocol/aave" target="_blank" rel="noopener noreferrer">DefiLlama</a>, 
            <a href="https://www.federalreserve.gov/releases/lbr/current/" target="_blank" rel="noopener noreferrer">Federal Reserve</a>,
            <a href="https://fred.stlouisfed.org" target="_blank" rel="noopener noreferrer">FRED</a>
          </p>
        </div>
      </main>

      <footer className="footer">
        <div className="footer-content">
          <p>Real-time comparison of Aave protocol with traditional banking institutions</p>
          <div className="disclaimer">
            <small>Data updates every 5 minutes. Banking data sourced from Federal Reserve reports. DeFi data from DefiLlama.</small>
          </div>
        </div>
      </footer>
    </div>
  );
}