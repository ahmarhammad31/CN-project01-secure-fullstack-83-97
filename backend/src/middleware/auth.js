// Session handling: issuing the JWT, carrying it in a cookie, and the two
// guards every protected route goes through.

import jwt from 'jsonwebtoken'
import bcrypt from 'bcryptjs'
import { config } from '../config.js'
import { query } from '../db.js'
import { fail, CODES } from '../utils/respond.js'

// --- password hashing -------------------------------------------------------

// Cost 12 means 2^12 rounds of key stretching: roughly a quarter of a second
// per hash on this hardware. That is unnoticeable for one login and brutal for
// an attacker trying billions of guesses against a stolen users table. bcrypt
// also salts every hash itself, so two users with the same password get
// different digests and one rainbow table cannot cover both.
export const hashPassword = (plaintext) => bcrypt.hash(plaintext, config.bcryptRounds)
export const verifyPassword = (plaintext, hash) => bcrypt.compare(plaintext, hash)

// Computed once at startup, at the same cost as a real hash.
//
// Why it exists: if login skipped bcrypt when the email is unknown, an
// unknown address would answer in ~1 ms and a known one in ~250 ms. Anyone
// could then enumerate which email addresses have accounts just by timing the
// replies, even though both get the identical "Invalid email or password."
// Comparing against this throwaway hash makes both paths do the same work.
export const DUMMY_PASSWORD_HASH = bcrypt.hashSync(
  'not-a-real-password-only-used-for-constant-time-comparison',
  config.bcryptRounds,
)

// --- the token ---------------------------------------------------------------

/**
 * HS256, with exactly the claims the PDF asks to show when the token is
 * decoded: sub (who), role (what they were when it was issued), iat, exp.
 * A JWT is SIGNED, not encrypted - anyone holding it can read these claims -
 * so nothing secret is ever put in them.
 */
export function signToken(user) {
  return jwt.sign(
    { sub: String(user.id), role: user.role },
    config.jwtSecret,
    { algorithm: 'HS256', expiresIn: config.jwtExpiresSeconds },
  )
}

/**
 * Cookie attributes, in one function so that logout clears the cookie with
 * exactly the attributes it was set with - a browser treats a cookie with a
 * different Path or SameSite as a different cookie and would keep the old one.
 *
 *  HttpOnly         JavaScript cannot read document.cookie for it, so an XSS
 *                   bug cannot steal the session token. This is also why the
 *                   PDF forbids localStorage and an Authorization header.
 *  SameSite=Strict  the browser never attaches it to a request started by
 *                   another site, which is the CSRF defence for this API.
 *  Secure           HTTPS only. On VM1 everything is TLS; it is turned off
 *                   only for plain-http local development.
 *  Path=/           one cookie for the whole origin.
 *  Max-Age          matches the token lifetime, so the browser drops the
 *                   cookie at about the moment the token stops verifying.
 */
export function cookieOptions(maxAgeSeconds) {
  return {
    httpOnly: true,
    sameSite: 'strict',
    secure: config.cookieSecure,
    path: '/',
    maxAge: maxAgeSeconds * 1000, // express wants milliseconds
  }
}

export function setSessionCookie(res, token) {
  res.cookie('token', token, cookieOptions(config.jwtExpiresSeconds))
}

export function clearSessionCookie(res) {
  res.cookie('token', '', cookieOptions(0))
}

// --- the guards ---------------------------------------------------------------

/**
 * Require a valid session. On success req.user is the row from the database.
 *
 * Two things here are the actual security:
 *  1. algorithms: ['HS256'] - the allowed algorithm is pinned by the server.
 *     Without it, jsonwebtoken would read the algorithm out of the token's own
 *     header, and an attacker could send {"alg":"none"} with no signature, or
 *     an RS256 token verified with the public key as an HMAC secret.
 *  2. The user is re-read from the database on every request and the ROLE
 *     COMES FROM THAT ROW, not from the token. A token minted while someone
 *     was an admin stops granting admin the moment the database says
 *     otherwise, and a token for a deleted account stops working at once.
 */
export async function requireAuth(req, res, next) {
  const token = req.cookies?.token
  if (!token) return fail(res, 401, CODES.UNAUTHENTICATED, 'You are not logged in.')

  let claims
  try {
    claims = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] })
  } catch {
    // Expired, tampered, wrong signature, alg:none, not a JWT at all - the
    // caller is told only that they are not logged in. Which of those it was
    // is not their business and the distinction would help an attacker.
    return fail(res, 401, CODES.UNAUTHENTICATED, 'You are not logged in.')
  }

  const { rows } = await query('SELECT id, name, email, role FROM users WHERE id = $1', [Number(claims.sub)])
  if (rows.length === 0) return fail(res, 401, CODES.UNAUTHENTICATED, 'You are not logged in.')

  req.user = rows[0]
  return next()
}

/** Admin-only routes. Authentication first, so an anonymous caller gets 401 and a logged-in non-admin gets 403. */
export async function requireAdmin(req, res, next) {
  await requireAuth(req, res, () => {
    if (req.user.role !== 'admin') {
      return fail(res, 403, CODES.FORBIDDEN, 'This action requires the admin role.')
    }
    return next()
  })
}
