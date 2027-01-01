/**
 * Addresses inside the `--docker` container.
 *
 * @module utils/docker-host
 */

/** Set by `frontguard run --docker` for the CLI in the container. */
export const IN_DOCKER_ENV = 'FRONTGUARD_IN_DOCKER';

/**
 * Rewrites `localhost`, `127.0.0.1` or `[::1]` URLs to `host.docker.internal` so the
 * container can reach a dev server running on the host machine.
 */
export function rewriteDockerHostUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) {
      parsed.hostname = 'host.docker.internal';
      const suffix = rawUrl.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]+/, '');
      if (parsed.pathname === '/' && !suffix.startsWith('/')) {
        return parsed.href.replace(/\/$/, '');
      }
      return parsed.href;
    }
    return rawUrl;
  } catch {
    return rawUrl;
  }
}

/** The address to use for a URL from the config or the environment, in or out of the container. */
export function reachableUrl(url: string, env: NodeJS.ProcessEnv = process.env): string {
  return env[IN_DOCKER_ENV] === '1' ? rewriteDockerHostUrl(url) : url;
}
