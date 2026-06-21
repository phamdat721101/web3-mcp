import './globals.css';
import { PrivyProviderWrapper } from './providers';

export const metadata = {
  title: 'web3-webmcp · portal',
  description: 'Make any web3 dApp agent-ready in 5 minutes',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-slate-50 text-slate-900">
        <PrivyProviderWrapper>{children}</PrivyProviderWrapper>
      </body>
    </html>
  );
}
