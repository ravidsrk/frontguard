import { Link } from '@tanstack/react-router'
import { Mark } from './Mark'

/** For any address the site does not have. */
export function NotFound() {
  return (
    <main id="main-content" className="fg-shell fg-lost">
      <title>Page not found — Frontguard</title>
      <Mark level="half" />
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
