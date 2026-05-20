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
