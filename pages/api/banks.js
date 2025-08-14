// pages/api/banks.js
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
        console.log('Fetching bank data from FDIC...');
        const fdic_endpoint = 'https://pfabankapi.app.cloud.gov/api/financials?filters=RISDATE:%2220250331%22%20AND%20!BKCLASS:NC%20AND%20!BKCLASS:NS%20AND%20!BKCLASS:CU&search=&&fields=RISDATE,CERT,NAMEFULL,CITY,STALP,BKCLASS,ASSET,DEPDOM,,MSA,MSA_NAME&sort_by=DEPDOM&sort_order=desc&limit=100';
        const data = await makeRequest(fdic_endpoint);
        res.status(200).json(JSON.parse(data));
    } catch (error) {
        console.error('Error fetching bank data:', error.message);
        res.status(500).json({ 
            error: 'Failed to fetch bank data', 
            details: error.message 
        });
    }
}