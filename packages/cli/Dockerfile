FROM --platform=linux/amd64 mcr.microsoft.com/playwright:v1.65.0-jammy

WORKDIR /app

# Install frontguard globally (pinned to repo VERSION — see packages/cli/package.json).
# Playwright browsers and system dependencies are already baked into the base image.
RUN npm install -g --omit=optional @frontguard/cli@0.3.0 \
 && npm cache clean --force \
 && chown -R pwuser:pwuser /app

# Opt-in to Chromium --no-sandbox only inside container builds, and run as non-root.
ENV FRONTGUARD_TELEMETRY=0 \
    FRONTGUARD_CHROMIUM_NO_SANDBOX=1 \
    NODE_ENV=production
USER pwuser

# Set default entrypoint
ENTRYPOINT ["frontguard"]
CMD ["run"]
