import { createFileRoute, Link } from '@tanstack/react-router'
import { InfoPage, InfoSection } from '../components/InfoPage'
import { Mark } from '../components/Mark'
import { buildSeoHead } from '../lib/seo'

export const Route = createFileRoute('/status')({
  head: () =>
    buildSeoHead({
      title: 'Release status — Frontguard',
      description: 'Which parts of Frontguard you can use today, such as the CLI and the Playwright plugin, and which are not ready yet, such as the Cloud API.',
      path: '/status',
    }),
  component: StatusPage,
})

function State({ level, children }: { level: 'full' | 'half' | 'none'; children: string }) {
  return (
    <p className="fg-mark" data-level={level}>
      <Mark level={level} />
      {children}
    </p>
  )
}

function DocsLink({ to, hash, children }: { to: string; hash?: string; children: string }) {
  return (
    <p>
      <Link to="/docs/$" params={{ _splat: to }} hash={hash} className="fg-link fg-link-alone">
        {children}
      </Link>
    </p>
  )
}

function StatusPage() {
  return (
    <InfoPage
      title="The CLI is public. Integrations remain pre-release."
      summary="What you can use today, and what is not ready yet."
    >
      <InfoSection title="Command line tool" note={<State level="full">On npm</State>}>
        <p>
          Version 0.2.2 is on npm. Source version 0.3.0 is a release candidate and has not been published yet.
          It catches more, and the docs describe it.
        </p>
        <DocsLink to="installation" hash="if-you-use-the-npm-version">
          What is different in 0.2.2
        </DocsLink>
      </InfoSection>
      <InfoSection title="Playwright plugin" note={<State level="full">On npm</State>}>
        <p>
          Compares a page from inside a test you already have. Version 0.2.2 is on npm. A few options
          are only in the repository.
        </p>
        <DocsLink to="playwright/api">See which options</DocsLink>
      </InfoSection>
      <InfoSection title="MCP server" note={<State level="half">On npm, but wait for 0.3.0</State>}>
        <p>
          Lets a coding agent read your last run. Version 0.2.2 cannot read a report on your machine
          yet, so it does not work without a Cloud API.
        </p>
        <DocsLink to="integrations/mcp">What it will do</DocsLink>
      </InfoSection>
      <InfoSection title="GitHub Actions" note={<State level="half">Works with a workflow file</State>}>
        <p>
          A workflow in your repository can check every pull request today. The packaged Action is
          pre-release: nobody has tested it in a project that is not ours.
        </p>
        <DocsLink to="guides/github-actions">Set up the workflow</DocsLink>
      </InfoSection>
      <InfoSection title="Docker image" note={<State level="none">Not published</State>}>
        <p>
          You can build it from the repository. We have not measured whether two machines get the same
          pictures from it.
        </p>
        <DocsLink to="cross-os-rendering">Build the image</DocsLink>
      </InfoSection>
      <InfoSection title="Hosted version" note={<State level="none">Not available</State>}>
        <p>
          The source of the Cloud API is in the repository. We do not run one, and there is no
          supported way to run it yourself yet.
        </p>
        <DocsLink to="self-host">Where self-hosting stands</DocsLink>
      </InfoSection>
      <InfoSection
        title="Netlify, Vercel, Slack and GitHub apps"
        note={<State level="none">Pre-release</State>}
      >
        <p>
          All four need a hosted Cloud API. You can already check a preview deployment by giving the
          command line tool its address.
        </p>
        <DocsLink to="integrations/vercel">Check a preview</DocsLink>
      </InfoSection>
    </InfoPage>
  )
}
