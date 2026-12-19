import type { ReactNode } from 'react';

// Navy page header + centred card used by login, sign-up and password pages
export default function AuthShell({ eyebrow, title, lead, children }: {
  eyebrow: string; title: string; lead: string; children: ReactNode;
}) {
  return (
    <>
      <header className="site-head">
        <div className="wrap">
          <a className="logo" href="/"><span className="logo-mark" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 56 56"><path d="M10 14 L28 44 L46 14" fill="none" stroke="#6B6974" strokeWidth={2.5}/><circle cx="10" cy="14" r="6" fill="#1C1C24" stroke="#9A99A3" strokeWidth={1.5}/><circle cx="46" cy="14" r="6" fill="#1C1C24" stroke="#9A99A3" strokeWidth={1.5}/><circle cx="28" cy="44" r="8.5" fill="#F2B705"/></svg></span>Vantora</a>
          <a className="btn btn-line" href="/" style={{ minHeight: 44 }}>Back to website</a>
        </div>
      </header>
      <main id="main">
        <section className="band navy page-head">
          <div className="wrap">
            <span className="eyebrow">{eyebrow}</span>
            <h1>{title}</h1>
            <p className="lead">{lead}</p>
          </div>
        </section>
        <section className="band">
          <div className="wrap">{children}</div>
        </section>
      </main>
    </>
  );
}

export function Notice({ kind, children }: { kind: 'error' | 'ok'; children: ReactNode }) {
  return (
    <div
      role={kind === 'error' ? 'alert' : 'status'}
      className="status show"
      style={kind === 'error' ? { background: 'rgba(161,29,29,.14)', borderColor: '#FF8A8A', color: '#FF8A8A' } : undefined}
    >
      {children}
    </div>
  );
}
