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
