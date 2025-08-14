// pages/api/aave.js
import https from 'https';

function makeRequest(targetUrl) {
    return new Promise((resolve, reject) => {
        https.get(targetUrl, (res) => {
            // Handle redirects
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                console.log(`Following redirect from ${targetUrl} to ${res.headers.location}`);
                return makeRequest(res.headers.location).then(resolve).catch(reject);
            }
            
            let data = '';
            
            res.on('data', (chunk) => {
                data += chunk;
            });
            
            res.on('end', () => {
                if (res.statusCode >= 200 && res.statusCode < 300) {
                    resolve(data);
                } else {
                    reject(new Error(`HTTP ${res.statusCode}: ${res.statusMessage}`));
                }
            });
        }).on('error', (err) => {
            reject(err);
        });
    });
}

export default async function handler(req, res) {
    // Enable CORS
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
    }

    if (req.method !== 'GET') {
        res.status(405).json({ error: 'Method not allowed' });
        return;
    }

    try {
        console.log('Fetching AAVE data from DefiLlama...');
        const data = await makeRequest('https://api.llama.fi/protocol/aave');
        res.status(200).json(JSON.parse(data));
    } catch (error) {
        console.error('Error fetching AAVE data:', error.message);
        res.status(500).json({ 
            error: 'Failed to fetch AAVE data', 
            details: error.message 
        });
    }
}