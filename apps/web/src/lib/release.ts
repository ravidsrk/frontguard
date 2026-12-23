/** The version this site describes. `npm run sync-version` sets it from VERSION. */
export const SITE_VERSION: string = '0.3.0'

/** The newest version on npm. Set it after publishing: once the two match, the notes about npm go away. */
export const PUBLISHED_VERSION: string = '0.2.2'

export const NPM_IS_BEHIND = SITE_VERSION !== PUBLISHED_VERSION
