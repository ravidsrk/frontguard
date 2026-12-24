import { Link } from '@tanstack/react-router'

/** For any address the site does not have. */
export function NotFound() {
  return (
    <main id="main-content" className="fg-shell fg-lost">
      <title>Page not found — Frontguard</title>
      <p className="film fg-lost-frame" aria-hidden="true">
        404
      </p>
      <h1>Page not found</h1>
      <p className="fg-lead">
        There is nothing at this address. The page may have moved, or the link has a typo in it.
      </p>
      <div className="fg-actions">
        <Link to="/" className="fg-btn fg-btn-main">
          Go to the homepage
        </Link>
        <Link to="/docs" className="fg-btn">
          Open the docs
        </Link>
      </div>
    </main>
  )
}
