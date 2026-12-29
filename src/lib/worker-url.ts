/**
 * Workers loaded from a normal address don't follow the page's content security
 * policy, but ones started from a blob inherit it. Going through a blob keeps
 * the code that handles people's files unable to contact other sites.
 */
export function guarded(url: string): string {
  const { href } = new URL(url, document.baseURI);
  return URL.createObjectURL(new Blob([`import ${JSON.stringify(href)};`], { type: 'text/javascript' }));
}
