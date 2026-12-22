/**
 * Rewrites an incoming link to the Profile tab so it opens the page that holds
 * Profile on iPhone (`/account`). The link may be a bare path or a full URL.
 * Anything below `/profile` (such as `/profile/settings`) is left alone.
 */
export function profileLinkForIphone(path: string): string {
  return path.replace(/^((?:[a-z][a-z0-9+.-]*:\/\/[^/?#]*)?\/?)profile\/?(?=$|[?#])/i, "$1account");
}
