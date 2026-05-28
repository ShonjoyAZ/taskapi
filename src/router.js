/**
 * A tiny path-pattern router: no dependencies, no regex surprise.
 *
 * Patterns are literal segments plus named parameters (`/tasks/:id`). The
 * router separates "no such path" (404) from "wrong method for this path"
 * (405, with an `allow` header listing what does work).
 */

import { MethodNotAllowed, NotFound, BadRequest } from './errors.js';

/**
 * Split a route pattern into literal and parameter segments.
 * @param {string} pattern
 * @returns {Array<{literal: string} | {param: string}>}
 */
export function compilePattern(pattern) {
  if (typeof pattern !== 'string' || !pattern.startsWith('/')) {
    throw new TypeError(`route pattern must be a string starting with "/", got ${pattern}`);
  }
  return pattern
    .split('/')
    .filter((segment) => segment.length > 0)
    .map((segment) =>
      segment.startsWith(':') ? { param: segment.slice(1) } : { literal: segment },
    );
}

/**
 * Trim trailing slashes and make sure the path starts with one.
 * @param {string} pathname
 */
export function normalizePath(pathname) {
  const withLeading = pathname.startsWith('/') ? pathname : `/${pathname}`;
  const trimmed = withLeading.replace(/\/+$/, '');
  return trimmed === '' ? '/' : trimmed;
}

/**
 * @param {string} value
 * @returns {string}
 */
function decodeSegment(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new BadRequest(`Malformed percent-encoding in path segment "${value}"`);
  }
}

/**
 * Match one compiled pattern against the path segments.
 * @param {Array<{literal: string} | {param: string}>} patternSegments
 * @param {string[]} pathSegments
 * @returns {Record<string, string> | null} params, or null when it does not match
 */
function matchSegments(patternSegments, pathSegments) {
  if (patternSegments.length !== pathSegments.length) return null;
  const params = {};
  for (let index = 0; index < patternSegments.length; index += 1) {
    const pattern = patternSegments[index];
    const value = pathSegments[index];
    if (pattern.literal !== undefined) {
      if (pattern.literal !== value) return null;
    } else {
      params[pattern.param] = decodeSegment(value);
    }
  }
  return params;
}

/**
 * Create a router. Handlers receive the request context and return
 * `{ status, body, headers }`.
 */
export function createRouter() {
  /** @type {Array<{method: string, pattern: string, segments: Array<object>, handler: Function}>} */
  const routes = [];

  /**
   * Register a route.
   * @param {string} method
   * @param {string} pattern
   * @param {Function} handler
   */
  function add(method, pattern, handler) {
    if (typeof handler !== 'function') {
      throw new TypeError(`handler for ${method} ${pattern} must be a function`);
    }
    const segments = compilePattern(pattern);
    const names = new Set();
    for (const segment of segments) {
      if (segment.param === undefined) continue;
      if (names.has(segment.param)) {
        throw new Error(`duplicate parameter ":${segment.param}" in pattern ${pattern}`);
      }
      names.add(segment.param);
    }
    routes.push({ method: method.toUpperCase(), pattern, segments, handler });
    return router;
  }

  const router = {
    add,
    get: (pattern, handler) => add('GET', pattern, handler),
    post: (pattern, handler) => add('POST', pattern, handler),
    put: (pattern, handler) => add('PUT', pattern, handler),
    patch: (pattern, handler) => add('PATCH', pattern, handler),
    delete: (pattern, handler) => add('DELETE', pattern, handler),

    /**
     * Find the handler for a request.
     * @param {string} method
     * @param {string} pathname
     * @returns {{handler: Function, params: Record<string, string>, route: {method: string, pattern: string}}}
     */
    resolve(method, pathname) {
      const normalized = normalizePath(pathname);
      const pathSegments = normalized.split('/').filter((segment) => segment.length > 0);
      const candidates = [];
      for (const route of routes) {
        const params = matchSegments(route.segments, pathSegments);
        if (params) candidates.push({ route, params });
      }
      if (candidates.length === 0) {
        throw new NotFound(`No route for ${method.toUpperCase()} ${normalized}`);
      }
      const wanted = method.toUpperCase() === 'HEAD' ? 'GET' : method.toUpperCase();
      const hit = candidates.find(({ route }) => route.method === wanted);
      if (!hit) {
        const allowed = [...new Set(candidates.map(({ route }) => route.method))];
        if (allowed.includes('GET')) allowed.push('HEAD');
        throw new MethodNotAllowed(
          `${method.toUpperCase()} is not allowed on ${normalized}`,
          { details: { allowed } },
        );
      }
      return {
        handler: hit.route.handler,
        params: hit.params,
        route: { method: hit.route.method, pattern: hit.route.pattern },
      };
    },

    /** Snapshot of the registered routes, useful for docs and tests. */
    routes() {
      return routes.map(({ method, pattern }) => ({ method, pattern }));
    },
  };

  return router;
}
