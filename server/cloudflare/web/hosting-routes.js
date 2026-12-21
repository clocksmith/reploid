/**
 * @fileoverview firebase.json's Hosting rules (redirects, rewrites, headers) as a runtime-neutral router, so another
 * host serves the packaged site (.firebase-hosting/reploid) the way Firebase Hosting does: the reploid-web Worker
 * (index.js) and Node tests use the same rules. Firebase's order holds: a redirect first, then a file that exists,
 * then the first rewrite that matches; header blocks apply by the requested path.
 */

const escape = (text) => text.replace(/[.+^$()|[\]\\]/g, (char) => `\\${char}`);

/** A Firebase Hosting glob (`**`, `*`, `?`, `{a,b}`) as regular-expression source, unanchored. */
function globSource(glob) {
  let source = '';
  for (let i = 0; i < glob.length; i += 1) {
    const char = glob[i];
    if (char === '*' && glob[i + 1] === '*') {
      // `**/` also matches no directory, so `**/*.html` matches `/index.html` and nested paths alike.
      if (glob[i + 2] === '/') { source += '(?:.*/)?'; i += 2; } else { source += '.*'; i += 1; }
    } else if (char === '*') source += '[^/]*';
    else if (char === '?') source += '[^/]';
    else if (char === '{') {
      const end = glob.indexOf('}', i);
      if (end < 0) throw new SyntaxError(`Unclosed { in Hosting glob: ${glob}`);
      source += `(?:${glob.slice(i + 1, end).split(',').map(escape).join('|')})`;
      i = end;
    } else source += escape(char);
  }
  return source;
}

/** A Firebase Hosting glob as an anchored regular expression over a path; a glob without a leading slash matches from the root. */
export function globToRegExp(glob) {
  const source = globSource(glob);
  return new RegExp(`^${source.startsWith('/') || source.startsWith('(?:.*/)?') ? '' : '/'}${source}$`);
}

/** A redirect source with `:name` segments, matched as Firebase does, and its destination filled in. */
function redirectMatcher({ source, destination, type }) {
  const names = [];
  const pattern = new RegExp(`^${source.split('/').map((part) => {
    if (part.startsWith(':')) { names.push(part.slice(1)); return '([^/]+)'; }
    return globSource(part);
  }).join('/')}$`);
  return (pathname) => {
    const match = pattern.exec(pathname);
    if (!match) return null;
    let location = destination;
    names.forEach((name, index) => { location = location.replaceAll(`:${name}`, match[index + 1]); });
    return { location, status: Number(type) || 301 };
  };
}

/** The Hosting site's router, from firebase.json's `hosting` entry. */
export function createHostingRoutes(hosting) {
  const redirects = (hosting.redirects || []).map(redirectMatcher);
  const rewrites = (hosting.rewrites || []).filter((rule) => rule.destination)
    .map((rule) => ({ pattern: globToRegExp(rule.source), destination: rule.destination }));
  const headers = (hosting.headers || []).map((rule) => ({ pattern: globToRegExp(rule.source), headers: rule.headers }));
  return {
    redirect(pathname) {
      for (const match of redirects) {
        const found = match(pathname);
        if (found) return found;
      }
      return null;
    },
    rewrite(pathname) { return rewrites.find((rule) => rule.pattern.test(pathname))?.destination ?? null; },
    headersFor(pathname) { return headers.filter((rule) => rule.pattern.test(pathname)).flatMap((rule) => rule.headers); }
  };
}
