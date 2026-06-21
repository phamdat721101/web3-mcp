'use client';

/**
 * /upgrade — Pro-tier upgrade page (v0.2.5.1 fix).
 *
 * Calls `/api/v1/upgrade/x402` and shows the payment intent (treasury / asset /
 * amount / memo) so the user knows where to send USDC. The n-payment webhook
 * flips their tier to Pro for 30 days on confirmation.
 *
 * SOLID — SRP: render-only. Quota refresh is handled by the webhook + the
 * wizard's localStorage hydration. No `useSearchParams` (avoids the static-
 * prerender Suspense hazard); `?ref=` read from window.location at run-time.
 */

import { useEffect, useState } from 'react';

export const dynamic = 'force-dynamic';

const API = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:3001';

interface Auth { token: string; user: { id: string; tier: string; quotaRemaining: number } }
interface Intent {
  treasury: string;
  asset: string;
  chainId: number;
  amount: string;
  memo: string;
  expiresAt: string;
  instructions: string;
}

export default function UpgradePage() {
  const [intent, setIntent] = useState<Intent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ref, setRef] = useState('portal');

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    setRef(params.get('ref') ?? 'portal');

    const raw = window.localStorage.getItem('webmcp_auth');
    if (!raw) {
      setError('Not signed in. Open the portal home and click "Sign in (dev)" first.');
      return;
    }
    const auth = JSON.parse(raw) as Auth;
    setBusy(true);
    void fetch(`${API}/api/v1/upgrade/x402`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${auth.token}` },
    })
      .then(async (r) => {
        if (!r.ok) throw new Error(await r.text());
        return r.json() as Promise<Intent>;
      })
      .then(setIntent)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  }, []);

  return (
    <main className="max-w-2xl mx-auto p-8">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold">Upgrade to Pro</h1>
        <p className="text-sm text-slate-600">
          5 USDC / 30 days · x402-USDC · no Stripe · referrer: <code>{ref}</code>
        </p>
      </header>

      {busy && <p className="text-slate-500">Loading payment intent…</p>}

      {error && (
        <div className="bg-red-50 border border-red-200 rounded p-4 text-sm text-red-800">
          <p className="font-medium mb-1">Could not load upgrade flow</p>
          <pre className="whitespace-pre-wrap text-xs">{error}</pre>
          <p className="mt-2">
            <a href="/" className="text-sky-600 underline">← Back to home</a>
          </p>
        </div>
      )}

      {intent && (
        <section className="bg-white rounded-lg p-6 shadow space-y-3">
          <h2 className="font-semibold">Pay this USDC transfer</h2>
          <p className="text-sm text-slate-600">{intent.instructions}</p>

          <dl className="grid grid-cols-3 gap-2 text-sm border rounded p-3">
            <dt className="font-medium text-slate-600">Amount</dt>
            <dd className="col-span-2 font-mono">{intent.amount} USDC</dd>

            <dt className="font-medium text-slate-600">Treasury</dt>
            <dd className="col-span-2 font-mono break-all">{intent.treasury}</dd>

            <dt className="font-medium text-slate-600">USDC contract</dt>
            <dd className="col-span-2 font-mono break-all">
              {intent.asset || '(set X402_USDC_ADDRESS in .env)'}
            </dd>

            <dt className="font-medium text-slate-600">Chain ID</dt>
            <dd className="col-span-2 font-mono">{intent.chainId}</dd>

            <dt className="font-medium text-slate-600">Memo (your userId)</dt>
            <dd className="col-span-2 font-mono break-all">{intent.memo}</dd>

            <dt className="font-medium text-slate-600">Expires</dt>
            <dd className="col-span-2 font-mono">{new Date(intent.expiresAt).toLocaleString()}</dd>
          </dl>

          <p className="text-xs text-slate-500">
            On confirmation, the n-payment webhook flips your tier to <strong>Pro</strong> for 30 days.
            Refresh the home page to see the updated quota.
          </p>

          <div className="flex gap-2">
            <a href="/" className="px-3 py-2 border rounded text-sm">← Back</a>
            <button
              onClick={() => navigator.clipboard.writeText(JSON.stringify(intent, null, 2))}
              className="px-3 py-2 bg-sky-600 text-white rounded text-sm"
            >
              Copy intent as JSON
            </button>
          </div>
        </section>
      )}
    </main>
  );
}
