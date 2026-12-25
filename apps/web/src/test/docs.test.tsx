import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { isNotFound, RouterProvider } from "@tanstack/react-router";
import { getRouter } from "../router";
import { Route as DocArticleRoute } from "../routes/docs/$";
import {
  articles,
  DOC_SLUGS,
  navGroups,
  plainText,
} from "../lib/docs-content";
import { searchDocs } from "../lib/docs-search";
import { FIRST_DOC_SLUG } from "../lib/site";
import { renderAt } from "./render-at";

const EXPECTED_NAV_LABELS = [
  "Start here",
  "Command line",
  "Playwright",
  "CI",
  "Features",
  "Plugins",
  "Coming from another tool",
  "Not ready yet",
  "About",
];

async function renderArticle(slug: string) {
  const router = getRouter();
  await act(async () => {
    await router.navigate({ to: "/docs/$", params: { _splat: slug } });
  });
  const view = render(<RouterProvider router={router} />);
  const article = view.container.querySelector("article");
  return { ...view, router, article, html: article?.innerHTML ?? "" };
}

function assertHtmlHygiene(html: string, slug: string) {
  expect(html, `${slug}: triple-backtick`).not.toContain("```");
  expect(html, `${slug}: double-backtick`).not.toContain("``");
  expect(html, `${slug}: script`).not.toMatch(/<script/i);
  expect(html, `${slug}: markdown link`).not.toMatch(/\[[^\]]+\]\([^)]+\)/);
  expect(html, `${slug}: raw bold`).not.toMatch(/\*\*[^*]+\*\*/);
  expect(html, `${slug}: nested pre`).not.toMatch(
    /<pre\b[^>]*>(?:(?!<\/pre>)[\s\S])*<pre\b/i,
  );
  expect(html.match(/<pre\b/gi)?.length ?? 0, `${slug}: balanced pre`).toBe(
    html.match(/<\/pre>/gi)?.length ?? 0,
  );
}

function article(id: string) {
  const value = articles.find((candidate) => candidate.id === id);
  expect(value, id).toBeDefined();
  return value!;
}

/** What a reader sees. In the HTML, code has spans for its colors and to keep flags in one piece. */
const textOf = (id: string) => plainText(article(id).html);

describe("docs content store", () => {
  it("gives every article an id of its own", () => {
    expect(new Set(DOC_SLUGS).size).toBe(articles.length);
  });

  it("keeps the full stop next to an option, also at the end of a line", () => {
    for (const { id, html } of articles) {
      expect(html.match(/<\/span><\/code>[.,;:!?)]/), id).toBeNull();
      expect(html, id).not.toContain("<code></code>");
    }
  });

  // R-843: `<days>` without an entity is a tag that no reader sees.
  it("has no word in angle brackets that the browser takes for a tag", () => {
    for (const { id, html } of articles) {
      const page = new DOMParser().parseFromString(html, "text/html");
      expect([...page.querySelectorAll("*")].filter((el) => el instanceof HTMLUnknownElement).map((el) => el.localName), id).toEqual([]);
    }
    expect(textOf("cli/commands")).toContain("--older-than <days>");
  });

  it("exposes nav groups matching the public docs tree", () => {
    const navIds = navGroups.flatMap((group) => group.ids);
    expect(navIds).toHaveLength(articles.length);
    expect(new Set(navIds).size).toBe(articles.length);
    expect(navGroups.map((group) => group.label)).toEqual(EXPECTED_NAV_LABELS);
    for (const slug of DOC_SLUGS) expect(navIds).toContain(slug);
  });

  it("keeps every article body valid and free of raw authoring artifacts", () => {
    for (const value of articles) {
      expect(value.html.length, value.id).toBeGreaterThan(50);
      expect(value.html, value.id).toContain("<h1");
      assertHtmlHygiene(value.html, value.id);
    }
  });

  it("documents explicit CLI baseline acceptance", () => {
    const quickStart = textOf("quick-start");
    expect(quickStart).toContain("frontguard update-baselines --confirm-baselines");
    expect(quickStart).toContain("git push origin frontguard-baselines");
    expect(quickStart).toContain("app terminal - leave running");
    expect(quickStart).toContain("baseUrl in your config");
    expect(quickStart).not.toContain("frontguard run --url");
    expect(quickStart.indexOf("frontguard update-baselines")).toBeLessThan(
      quickStart.indexOf("frontguard run"),
    );

    const allText = articles.map((value) => plainText(value.html)).join("\n");
    expect(allText).not.toContain("saved automatically");
    expect(allText).not.toMatch(/first run captures baselines/i);
    expect(allText).not.toMatch(/baselines in one run/i);
    expect(allText).not.toMatch(/frontguard baseline\s/);
  });

  it("distinguishes Playwright-package baselines from the CLI contract", () => {
    const playwright = textOf("playwright/index");
    expect(playwright).toContain("visualTest creates a missing baseline");
    expect(playwright).toContain("isNewBaseline: true");
    expect(playwright).toContain("FRONTGUARD_UPDATE=1");
    expect(playwright).not.toContain("expectVisual");
  });

  it("documents threshold units and error-first exit codes", () => {
    const commands = textOf("cli/commands");
    expect(commands).toContain("Changed-pixel ratio (0-1; 0.01 = 1%)");
    expect(commands).toContain("0.05 = 5%");
    expect(commands).toContain("errors take precedence over regressions");
    expect(commands).not.toMatch(/threshold percentage/i);
    expect(commands).not.toMatch(/threshold \(0[-–]100\)/i);
  });

  it("separates the generated workflow from the pre-release composite Action", () => {
    const generated = textOf("guides/github-actions");
    expect(generated).toContain("comparison-only");
    expect(generated).toContain("contents: read");
    expect(generated).toContain("separate explicit workflow");
    expect(generated).toContain("frontguard-baselines");
    expect(generated).toContain("fetch-depth: 1");

    const action = textOf("ci-cd/github-actions");
    expect(action).toContain("Pre-release Action");
    expect(action).not.toContain("uses: ravidsrk/frontguard@v0");
    expect(action).toContain("external consumer smoke");
    expect(action).toContain("repo-root action.yml");
    expect(action).toContain("require the workflow to push");
  });

  it("marks every cloud-dependent integration as unavailable by default", () => {
    for (const id of [
      "guides/cloud-api",
      "integrations/mcp",
      "integrations/netlify",
      "integrations/slack",
      "integrations/vercel",
    ]) {
      expect(article(id).html, id).toMatch(/CLOUD API URL REQUIRED|no working hosted default/i);
      expect(article(id).html, id).not.toContain("https://api.frontguard.dev");
    }
  });

  it("keeps marketplace and hosted integration claims explicitly pre-release", () => {
    for (const id of [
      "integrations/netlify",
      "integrations/slack",
      "integrations/vercel",
      "integrations/github",
    ]) {
      expect(article(id).html, id).toMatch(/PRE-RELEASE|not a verified marketplace/i);
      expect(article(id).html, id).not.toMatch(
        /github\.com\/(?:marketplace|apps)\/frontguard|frontguard\/frontguard-action/i,
      );
    }
  });

  it("labels experimental and unvalidated paths without guarantees", () => {
    expect(article("guides/ai-fixes").html).toContain("separate opt-ins");
    expect(article("guides/performance-budgets").html).toContain(
      "not a verified standalone CI gate",
    );
    expect(article("sandbox").html).toContain("not correctness guarantees");
    const renderer = textOf("cross-os-rendering");
    expect(renderer).toContain("Not validated");
    expect(renderer).toContain("repository-source-only");
    expect(renderer).toContain("npm pack ./packages/cli");
    expect(renderer).toContain("frontguard-cli.tgz");
    expect(renderer).toContain("docker build --platform linux/amd64");
    expect(renderer).toContain("not yet published");
  });

  it("publishes only the measured validation result", () => {
    const table = new DOMParser()
      .parseFromString(article("results").html, "text/html")
      .querySelector("table");
    const rows = [...(table?.rows ?? [])].map((row) => [...row.cells].map((cell) => cell.textContent));
    expect(rows).toEqual([
      ["What we measured", "Result"],
      ["Date", "June 20, 2026"],
      ["Apps that started", "2 / 5"],
      ["Page rechecks that finished", "39 / 43"],
      ["False alarms among those", "0"],
      ["Machine", "one macOS host"],
      ["AI review", "off"],
      ["Version", "0.2.0"],
    ]);
  });

  it("keeps unsupported launch claims out of all article bodies", () => {
    const allHtml = articles.map((value) => value.html).join("\n");
    expect(allHtml).not.toMatch(/DOM \+ computed-style|computed-style diff/i);
    expect(allHtml).not.toMatch(/~40%|73%|<10%|\$100M|\$20B\+|~90%/);
    expect(allHtml).not.toMatch(/only fixes that provably|maps it to the exact code/i);
    expect(allHtml).not.toMatch(/byte-equivalent|most popular|in \d+ minutes/i);
    expect(allHtml).not.toMatch(/Start 14-day trial|Frontguard charges a flat fee/i);
  });
});

describe("docs search", () => {
  it("puts an article with that name first", () => {
    expect(searchDocs("quick start")[0].article.id).toBe("quick-start");
    expect(searchDocs("SLACK")[0].article.id).toBe("integrations/slack");
  });

  it("names the sections that match, and those exist", () => {
    const [hit] = searchDocs("merge queue");
    expect(hit.article.id).toBe("guides/github-actions");
    expect(hit.sections[0]).toMatchObject({ id: "merge-queue" });
    for (const { article: found, sections } of searchDocs("baseline")) {
      for (const { id } of sections) expect(found.html, found.id).toContain(`<h2 id="${id}">`);
    }
  });

  it("wants every word, and finds nothing for words the docs do not use", () => {
    for (const { article: found } of searchDocs("dark baseline")) {
      expect(textOf(found.id).toLowerCase()).toMatch(/dark/);
      expect(textOf(found.id).toLowerCase()).toMatch(/baseline/);
    }
    expect(searchDocs("baseline xylophone")).toEqual([]);
    expect(searchDocs("   ")).toEqual([]);
  });
});

describe("docs routes", () => {
  it("searches as you type, and Enter opens the first result", async () => {
    const { router } = await renderArticle(FIRST_DOC_SLUG);
    const search = screen.getByRole("searchbox", { name: "Search the docs", hidden: true });

    fireEvent.change(search, { target: { value: "xylophone" } });
    expect(screen.getByRole("status", { hidden: true })).toHaveTextContent("Nothing found");

    fireEvent.change(search, { target: { value: "accessibility" } });
    expect(screen.getByRole("status", { hidden: true })).toHaveTextContent(
      `${searchDocs("accessibility").length} articles`,
    );
    expect(screen.queryByRole("heading", { name: "Start here", hidden: true })).not.toBeInTheDocument();
    await act(async () => { fireEvent.submit(search.closest("form")!); });
    expect(router.state.location.pathname).toBe("/docs/guides/accessibility");

    fireEvent.click(screen.getByRole("button", { name: "Show all", hidden: true }));
    expect(search).toHaveValue("");
    expect(screen.getByRole("heading", { name: "Start here", hidden: true })).toBeInTheDocument();
  });

  it("opens both lists from buttons on a screen without room for them", async () => {
    await renderArticle(FIRST_DOC_SLUG);
    for (const [button, title] of [[`All ${articles.length} articles`, "All articles"], ["On this page", "On this page"]]) {
      const target = screen.getByRole("button", { name: button }).getAttribute("popovertarget");
      const drawer = document.getElementById(target ?? "");
      expect(drawer).toHaveAttribute("popover", "auto");
      expect(drawer).toHaveAttribute("aria-label", title);
      expect(within(drawer!).getByRole("button", { name: "Close", hidden: true })).toHaveAttribute(
        "popovertarget",
        target,
      );
    }
  });

  it("redirects /docs to the first article", async () => {
    const router = getRouter();
    await act(async () => {
      await router.navigate({ to: "/docs" });
    });
    expect(router.state.location.pathname).toBe(`/docs/${FIRST_DOC_SLUG}`);
  });

  it("renders every article slug with real HTML elements", async () => {
    const router = getRouter();
    await act(async () => {
      await router.navigate({
        to: "/docs/$",
        params: { _splat: DOC_SLUGS[0] },
      });
    });
    const view = render(<RouterProvider router={router} />);
    for (const slug of DOC_SLUGS) {
      await act(async () => {
        await router.navigate({ to: "/docs/$", params: { _splat: slug } });
      });
      const html = view.container.querySelector("article")?.innerHTML ?? "";
      expect(html.length, slug).toBeGreaterThan(50);
      expect(html, slug).toContain("<h1");
      assertHtmlHygiene(html, slug);
    }
    cleanup();
  }, 30000);

  it("renders representative articles", async () => {
    const { html: installHtml } = await renderArticle("installation");
    expect(installHtml).toContain("<pre");
    cleanup();

    const { html: comparisonHtml } = await renderArticle(
      "comparisons/frontguard-vs-argos",
    );
    expect(comparisonHtml).toContain("Argos");
    cleanup();

    const { html: cliHtml } = await renderArticle("cli/commands");
    expect(cliHtml).toContain("Exit codes");
    cleanup();
  });

  it("throws TanStack notFound() and shows 404 fallback for unknown slugs", async () => {
    const loader = DocArticleRoute.options.loader;
    expect(typeof loader).toBe("function");
    let thrown: unknown;
    try {
      if (typeof loader === "function") {
        await loader({
          params: { _splat: "getting-started/quickstart" },
        } as never);
      }
    } catch (err) {
      thrown = err;
    }
    expect(isNotFound(thrown)).toBe(true);

    await renderAt("/docs/this-slug-does-not-exist");
    expect(screen.getByRole("heading", { name: /page not found/i })).toBeInTheDocument();
    expect(screen.getByText(/no docs article matches/i)).toBeInTheDocument();
    expect(screen.queryByText("On this page")).not.toBeInTheDocument();
  });

  it("suggests articles when an address is nearly right", async () => {
    await renderAt("/docs/migrate-from-backstop");
    const main = within(screen.getByRole("main"));
    expect(main.getByRole("heading", { name: "Did you mean one of these?" })).toBeInTheDocument();
    expect(main.getByRole("link", { name: article("guides/migrate-from-backstopjs").label })).toHaveAttribute(
      "href",
      "/docs/guides/migrate-from-backstopjs",
    );
  });

  it("goes back and forth in the order of the sidebar", async () => {
    const pager = () =>
      within(screen.getByRole("navigation", { name: "Previous and next article" }))
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("href")]);
    const previous = (index: number) => [`Previous ${articles[index].label}`, `/docs/${articles[index].id}`];
    const next = (index: number) => [`Next ${articles[index].label}`, `/docs/${articles[index].id}`];

    await renderAt(`/docs/${articles[0].id}`);
    expect(pager()).toEqual([next(1)]);
    cleanup();
    await renderAt(`/docs/${articles[5].id}`);
    expect(pager()).toEqual([previous(4), next(6)]);
    cleanup();
    await renderAt(`/docs/${articles.at(-1)!.id}`);
    expect(pager()).toEqual([previous(articles.length - 2)]);
  });

  it("lists every article in the sidebar, under its section, and marks the open one", async () => {
    await renderAt(`/docs/${FIRST_DOC_SLUG}`);
    const sidebar = document.getElementById("docs-nav")!;
    const sections = [...sidebar.querySelectorAll("section")].map((section) => ({
      label: section.querySelector("h3")?.textContent,
      ids: [...section.querySelectorAll("a")].map((link) => link.getAttribute("href")?.replace("/docs/", "")),
    }));
    expect(sections).toEqual(navGroups);
    expect(sidebar.querySelector("[aria-current]")).toHaveAttribute("href", `/docs/${FIRST_DOC_SLUG}`);
  });

  it("has a skip link, links to its own headings, and a copy button for code", async () => {
    const { container } = await renderAt(`/docs/cli/commands`);
    expect(screen.getByRole("link", { name: "Skip to main content" })).toHaveAttribute(
      "href",
      "#main-content",
    );
    expect(container.querySelector("main#main-content")).toBeInTheDocument();
    expect(container.querySelector("footer.fg-footer")).toBeInTheDocument();

    const headings = [...container.querySelectorAll("article h2")].map((heading) => `#${heading.id}`);
    const toc = [...document.querySelectorAll("#docs-toc a")].map((link) => link.getAttribute("href"));
    expect(toc).toEqual(headings);
    expect(toc).toContain("#threshold-units");

    const snippets = container.querySelectorAll("article .fg-code:not(.fg-term)");
    expect(snippets.length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: "Copy code snippet" })).toHaveLength(snippets.length);
  });

  it("marks the section you are reading, also after a jump over several", async () => {
    const { container } = await renderAt(`/docs/cli/commands`);
    const headings = [...container.querySelectorAll<HTMLElement>("article h2")];
    const marked = () => document.querySelector("#docs-toc [aria-current]")?.getAttribute("href") ?? null;
    // jsdom has no layout, so say where each heading is: 1,000 px apart, the first one 500 px down.
    let scrolled = 0;
    headings.forEach((heading, index) => {
      heading.getBoundingClientRect = () => ({ top: 500 + index * 1000 - scrolled }) as DOMRect;
    });
    const scrollTo = (top: number) => {
      scrolled = top;
      fireEvent.scroll(window);
    };

    scrollTo(0);
    expect(marked()).toBeNull();
    scrollTo(headings.length * 1000);
    expect(marked()).toBe(`#${headings.at(-1)?.id}`);
    scrollTo(1500);
    expect(marked()).toBe(`#${headings[1].id}`);
    scrollTo(0);
    expect(marked()).toBeNull();
  });
});

describe("docs clipboard feedback", () => {
  const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  });

  function copyButton(kind: string) {
    return kind === "page"
      ? screen.getByRole("button", { name: "Copy article content" })
      : screen.getAllByRole("button", { name: "Copy code snippet" })[0];
  }

  function deferredWrite() {
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
    return { promise, resolve, reject };
  }

  it.each(["page", "snippet"])("keeps the newest %s success when an older write later fails", async (kind) => {
    const first = deferredWrite();
    const latest = deferredWrite();
    const writeText = vi.fn<(text: string) => Promise<void>>()
      .mockReturnValueOnce(first.promise).mockReturnValueOnce(latest.promise);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    await renderArticle("cli/commands");
    vi.useFakeTimers();
    const button = copyButton(kind);
    fireEvent.click(button);
    fireEvent.click(button);
    expect(writeText).toHaveBeenCalledTimes(2);
    await act(async () => { latest.resolve(); });
    expect(button.textContent).toMatch(/Copied/);
    await act(async () => { first.reject(new Error("Older write denied")); });
    expect(button.textContent).toMatch(/Copied/);
    expect(button.textContent).not.toMatch(/Copy failed/);
    await act(async () => { vi.advanceTimersByTime(1800); });
    expect(button.textContent).not.toMatch(/Copied|Copy failed/);
  });

  it.each(["page", "snippet"])("keeps the newest %s failure when an older write later succeeds", async (kind) => {
    const first = deferredWrite();
    const latest = deferredWrite();
    const writeText = vi.fn<(text: string) => Promise<void>>()
      .mockReturnValueOnce(first.promise).mockReturnValueOnce(latest.promise);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    await renderArticle("cli/commands");
    const button = copyButton(kind);
    fireEvent.click(button);
    fireEvent.click(button);
    await act(async () => { latest.reject(new Error("Newest write denied")); });
    expect(button.textContent).toMatch(/Copy failed/);
    await act(async () => { first.resolve(); });
    expect(button.textContent).toMatch(/Copy failed/);
    expect(button.textContent).not.toMatch(/Copied/);
  });

  it.each(["page", "snippet"])("discards a pending %s write after navigating to another article", async (kind) => {
    const pending = deferredWrite();
    const writeText = vi.fn<(text: string) => Promise<void>>().mockReturnValue(pending.promise);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const { router } = await renderArticle("cli/commands");
    const oldButton = copyButton(kind);
    fireEvent.click(oldButton);
    await act(async () => {
      await router.navigate({ to: "/docs/$", params: { _splat: "guides/accessibility" } });
    });
    const timer = vi.spyOn(window, "setTimeout");
    await act(async () => { pending.resolve(); });
    expect(copyButton(kind).textContent).not.toMatch(/Copied|Copy failed/);
    expect(timer.mock.calls.filter(([, delay]) => delay === 1800)).toHaveLength(0);
    if (kind === "snippet") {
      expect(oldButton.isConnected).toBe(false);
      expect(oldButton.textContent).toBe("Copy");
    }
    await act(async () => {
      await router.navigate({ to: "/docs/$", params: { _splat: "cli/commands" } });
    });
    expect(copyButton(kind).textContent).not.toMatch(/Copied|Copy failed/);
  });

  it.each(["page", "snippet"])("waits for the %s clipboard write before showing success", async (kind) => {
    let finishWrite!: () => void;
    const writeText = vi.fn<(text: string) => Promise<void>>(() => new Promise<void>((resolve) => { finishWrite = resolve; }));
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    await renderArticle("cli/commands");
    const button = copyButton(kind);
    fireEvent.click(button);
    expect(writeText).toHaveBeenCalledOnce();
    expect(writeText.mock.calls[0]?.[0]).not.toBe("");
    expect(button.textContent).not.toMatch(/Copied/);
    await act(async () => { finishWrite(); });
    expect(button.textContent).toMatch(/Copied/);
  });

  it.each(["page", "snippet"])("reports a denied %s clipboard write without false success", async (kind) => {
    const writeText = vi.fn().mockRejectedValue(new Error("Clipboard permission denied"));
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    await renderArticle("cli/commands");
    const button = copyButton(kind);
    await act(async () => { fireEvent.click(button); });
    expect(button.textContent).toMatch(/Copy failed/);
    expect(button.textContent).not.toMatch(/Copied/);
  });

  it.each(["page", "snippet"])("reports unavailable clipboard access for %s copies", async (kind) => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    await renderArticle("cli/commands");
    const button = copyButton(kind);
    await act(async () => { fireEvent.click(button); });
    expect(button.textContent).toMatch(/Copy failed/);
    expect(button.textContent).not.toMatch(/Copied/);
  });
});
