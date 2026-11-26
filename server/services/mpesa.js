import { Buffer } from 'node:buffer';

const REQUIRED = ['MPESA_CONSUMER_KEY', 'MPESA_CONSUMER_SECRET', 'MPESA_SHORTCODE', 'MPESA_PASSKEY', 'MPESA_CALLBACK_URL'];
export const mpesaConfigured = () => REQUIRED.every((key) => process.env[key]);

async function providerJson(url, init) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(body.errorMessage || body.error_description || `Daraja returned HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return body;
}

export async function startMpesaStk(phone, amount, accountReference, description = 'School fees') {
  if (!mpesaConfigured()) throw new Error('M-Pesa is not configured on this server');
  const base = process.env.MPESA_ENV === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke';
  const basic = Buffer.from(`${process.env.MPESA_CONSUMER_KEY}:${process.env.MPESA_CONSUMER_SECRET}`).toString('base64');
  const token = await providerJson(`${base}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: `Basic ${basic}` },
  });
  const timestamp = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date()).filter((part) => part.type !== 'literal').map((part) => part.value).join('');
  const shortcode = process.env.MPESA_SHORTCODE;
  const password = Buffer.from(`${shortcode}${process.env.MPESA_PASSKEY}${timestamp}`).toString('base64');
  return providerJson(`${base}/mpesa/stkpush/v1/processrequest`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      BusinessShortCode: shortcode, Password: password, Timestamp: timestamp,
      TransactionType: 'CustomerPayBillOnline', Amount: Math.trunc(amount),
      PartyA: phone.replace(/^\+/, ''), PartyB: shortcode, PhoneNumber: phone.replace(/^\+/, ''),
      CallBackURL: process.env.MPESA_CALLBACK_URL,
      AccountReference: String(accountReference).slice(0, 12), TransactionDesc: description.slice(0, 13),
    }),
  });
}
