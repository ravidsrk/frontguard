import { Link } from '@tanstack/react-router'

const MORE = [
  { title: 'Storybook', text: 'Point it at a running Storybook and it checks your stories too.', doc: 'integrations/storybook' },
  { title: 'Steps before the picture', text: 'Open a menu, fill in a form or switch a tab first.', doc: 'cli/configuration' },
  { title: 'Light, dark and more', text: 'Check a page in several color schemes, languages or contrast settings.', doc: 'cli/configuration' },
  { title: 'Private data', text: 'Covers passwords, card fields and anything you mark, before the picture is saved.', doc: 'cli/configuration' },
  { title: 'Accessibility', text: 'Runs axe on the same pages and lists what it finds.', doc: 'guides/accessibility' },
  { title: 'Performance budgets', text: 'Reports load time, layout shift and page weight. Experimental.', doc: 'guides/performance-budgets' },
  { title: 'Third-party scripts', text: 'Tells you when a page starts loading a script from somewhere new.', doc: 'guides/third-party-scripts' },
  { title: 'Your live site', text: 'Checks a real URL on your schedule and calls a webhook when it drifts.', doc: 'guides/production-monitoring' },
  { title: 'Your own plugin', text: 'Nine hooks in TypeScript, from discovery to the final report.', doc: 'guides/custom-plugins' },
]

export function MoreChecks() {
  return (
    <section className="fg-section fg-section-ruled">
      <div className="fg-shell">
        <h2>More it can do</h2>
        <ul className="fg-more fg-plain-list">
          {MORE.map((item) => (
            <li key={item.title}>
              <h3>
                <Link to="/docs/$" params={{ _splat: item.doc }}>
                  {item.title}
                </Link>
              </h3>
              <p>{item.text}</p>
            </li>
          ))}
        </ul>
        <div className="fg-ai">
          <h3>AI can explain a change. It never decides whether the run passes.</h3>
          <div>
            <p>
              Add your own OpenAI, Anthropic or Gemini key and a model describes what changed and how
              serious it looks. It can also suggest a CSS fix and try it on the page, which is still
              experimental. We have not measured how often it is right, so treat it as a second
              opinion.
            </p>
            <p>
              Leave it off, which is the default, and no picture goes to a model.{' '}
              <Link to="/docs/$" params={{ _splat: 'guides/ai-analysis' }} className="fg-link">
                How the AI review works
              </Link>
            </p>
          </div>
        </div>
      </div>
    </section>
  )
}
