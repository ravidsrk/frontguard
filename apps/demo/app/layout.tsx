import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Acme Bike Repair, a Frontguard demo',
  description: 'A demo app for visual regression testing with Frontguard',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const negativeControl = process.env.FRONTGUARD_DEMO_NEGATIVE_CONTROL === '1';

  return (
    <html lang="en">
      <body>
        <header className="bar">
          <div className="wrap">
            <a href="/" className="name">Acme Bike Repair</a>
            <nav aria-label="Pages">
              <a href="/pricing">Prices</a>
              <a href="/about">Workshop</a>
            </nav>
          </div>
        </header>
        <main
          data-frontguard-negative-control={negativeControl ? 'enabled' : undefined}
          style={negativeControl ? { transform: 'translateX(160px)' } : undefined}
        >
          {children}
        </main>
        <footer className="foot">
          <div className="wrap">
            An invented shop, made to test <a href="https://github.com/ravidsrk/frontguard">Frontguard</a>.
          </div>
        </footer>
      </body>
    </html>
  );
}
