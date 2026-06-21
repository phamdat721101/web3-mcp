'use client';

import { PrivyProvider } from '@privy-io/react-auth';

export function PrivyProviderWrapper({ children }: { children: React.ReactNode }) {
  const appId = process.env.NEXT_PUBLIC_PRIVY_APP_ID;
  if (!appId) {
    // Dev fallback — bypasses Privy entirely. Real auth still needs PRIVY_APP_ID.
    return <>{children}</>;
  }
  return (
    <PrivyProvider
      appId={appId}
      config={{
        loginMethods: ['email', 'wallet'],
        appearance: { theme: 'light', accentColor: '#0ea5e9' },
      }}
    >
      {children}
    </PrivyProvider>
  );
}
