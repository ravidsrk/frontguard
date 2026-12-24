import { createFileRoute } from "@tanstack/react-router";
import { buildSeoHead } from "../lib/seo";
import {
  FRONTGUARD_ORGANIZATION,
  FRONTGUARD_WEBSITE,
  jsonLdScript,
} from "../lib/schema-org";
import { Closing } from "../components/home/Closing";
import { Hero } from "../components/home/Hero";
import { HowItWorks } from "../components/home/HowItWorks";
import { MoreChecks } from "../components/home/MoreChecks";
import { NoiseRules } from "../components/home/NoiseRules";
import { WhatWeTested } from "../components/home/WhatWeTested";
import { WhereItRuns } from "../components/home/WhereItRuns";

const SEO_TITLE = "Frontguard — Catch the regression, not the noise";
const SEO_DESCRIPTION =
  "Frontguard screenshots every page of your web app, compares it with the version you approved and fails the build when it changed. Free, MIT, for CI and tests.";

const SOFTWARE_JSON_LD = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: "Frontguard",
  applicationCategory: "DeveloperApplication",
  applicationSubCategory: "Testing Tool",
  operatingSystem: "Linux, macOS, Windows",
  description:
    "Open-source frontend visual regression testing with optional model-assisted review.",
  url: "https://frontguard.dev",
  license: "https://opensource.org/licenses/MIT",
  downloadUrl: "https://www.npmjs.com/package/@frontguard/cli",
  author: {
    "@type": "Person",
    name: "Ravindra Kumar",
    url: "https://github.com/ravidsrk",
  },
  codeRepository: "https://github.com/ravidsrk/frontguard",
  offers: [
    {
      "@type": "Offer",
      name: "Free CLI",
      price: "0",
      priceCurrency: "USD",
      description: "MIT-licensed CLI. Bring your own OpenAI, Anthropic, Gemini, or custom baseUrl key.",
    },
  ],
};

export const Route = createFileRoute("/")({
  head: () =>
    buildSeoHead({
      title: SEO_TITLE,
      description: SEO_DESCRIPTION,
      path: "/",
      extraMeta: [{ "script:ld+json": SOFTWARE_JSON_LD }],
      scripts: [
        jsonLdScript(FRONTGUARD_ORGANIZATION),
        jsonLdScript(FRONTGUARD_WEBSITE),
      ],
    }),
  component: Home,
});

function Home() {
  return (
    <main id="main-content">
      <Hero />
      <HowItWorks />
      <NoiseRules />
      <WhereItRuns />
      <MoreChecks />
      <WhatWeTested />
      <Closing title="Start with one page.">
        Set it up, approve one page, then break something on purpose and run it again.
      </Closing>
    </main>
  );
}
