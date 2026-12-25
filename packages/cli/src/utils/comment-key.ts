/** `FRONTGUARD_COMMENT_KEY` as it is shown and stored: letters, digits, dots, and single dashes. */
export function cleanCommentKey(key: string | undefined): string {
  return (key ?? '').replace(/[^a-zA-Z0-9._]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
}
