// /api/v1/auth - register, login, logout, who-am-I, change password.

import { Router } from 'express'
import { config } from '../config.js'
import { query, isUniqueViolation } from '../db.js'
import { registerSchema, loginSchema, changePasswordSchema } from '../schemas.js'
import { validate } from '../middleware/validate.js'
import {
  requireAuth,
  hashPassword,
  verifyPassword,
  signToken,
  setSessionCookie,
  clearSessionCookie,
  DUMMY_PASSWORD_HASH,
} from '../middleware/auth.js'
import { ok, fail, CODES } from '../utils/respond.js'

export const authRouter = Router()

// The only shape a user is ever returned in. password_hash is not selected in
// the first place, so it cannot leak by someone adding a field later.
const publicUser = (row) => ({ id: row.id, name: row.name, email: row.email, role: row.role })

// POST /auth/register ---------------------------------------------------------
authRouter.post('/register', validate(registerSchema), async (req, res) => {
  const { name, email, password } = req.valid
  const passwordHash = await hashPassword(password)

  try {
    // role is NOT taken from the request. It is written as the literal 'user'
    // here, so a posted {"role":"admin"} cannot create an admin even if the
    // schema's stripping were removed. Admins are made only by scripts/seed-admin.js.
    const { rows } = await query(
      `INSERT INTO users (name, email, password_hash, role)
       VALUES ($1, $2, $3, 'user')
       RETURNING id, name, email, role`,
      [name, email, passwordHash],
    )
    // No cookie here: registering does not log you in. The frontend calls
    // /auth/login straight afterwards, which keeps one single place where a
    // session can begin - and that place always checks a password.
    return ok(res, publicUser(rows[0]), 201)
  } catch (err) {
    // The UNIQUE index on users.email is what actually prevents duplicates.
    // Checking with a SELECT first would still leave a race between the check
    // and the insert, so the constraint violation is handled instead.
    if (isUniqueViolation(err)) {
      return fail(res, 409, CODES.EMAIL_IN_USE, 'That email address is already registered.')
    }
    throw err // anything else is for the error handler: 503 or 500
  }
})

// POST /auth/login ------------------------------------------------------------
authRouter.post('/login', validate(loginSchema), async (req, res) => {
  const { email, password } = req.valid

  const { rows } = await query('SELECT id, name, email, role, password_hash FROM users WHERE email = $1', [email])
  const user = rows[0]

  // bcrypt runs even when the email is unknown, against a dummy hash of the
  // same cost, so an unknown address and a wrong password take the same time.
  const matches = await verifyPassword(password, user ? user.password_hash : DUMMY_PASSWORD_HASH)

  if (!user || !matches) {
    // One message for both cases. "No such user" would turn this endpoint into
    // a way to test which email addresses are registered.
    return fail(res, 401, CODES.INVALID_CREDENTIALS, 'Invalid email or password.')
  }

  // The token goes in the cookie and nowhere else - never in the response
  // body, where JavaScript (and therefore an XSS payload) could read it.
  setSessionCookie(res, signToken(user))
  return ok(res, publicUser(user))
})

// POST /auth/logout -----------------------------------------------------------
authRouter.post('/logout', (req, res) => {
  // No auth required: logging out must work even with an expired or broken
  // token, otherwise a stuck session could never be cleared.
  // Only the server can delete an HttpOnly cookie, which is why this endpoint
  // exists at all - the page cannot do it in JavaScript.
  clearSessionCookie(res)
  return ok(res, { loggedOut: true })
})

// GET /auth/me ----------------------------------------------------------------
authRouter.get('/me', requireAuth, (req, res) => {
  // The frontend cannot read the cookie, so this is how it learns who it is
  // after every reload - and the role it renders with comes from the server.
  return ok(res, publicUser(req.user))
})

// PUT /auth/password ----------------------------------------------------------
authRouter.put('/password', requireAuth, validate(changePasswordSchema), async (req, res) => {
  // Order matters and is part of the contract: the new password's rules are
  // checked (by validate, above) BEFORE the current password. A weak new
  // password is a 400 about new_password; only then is the current one tested.
  const { new_password, current_password } = req.valid

  // The demo password is public, so knowing it proves nothing. Without this
  // check, any visitor could change it and lock everyone else out.
  if (config.demoEmail && req.user.email === config.demoEmail) {
    return fail(res, 403, CODES.FORBIDDEN, 'The password of the shared demo account cannot be changed.')
  }

  const { rows } = await query('SELECT password_hash FROM users WHERE id = $1', [req.user.id])
  if (rows.length === 0) return fail(res, 401, CODES.UNAUTHENTICATED, 'You are not logged in.')

  // Re-proving the current password is what stops someone who walked up to an
  // unlocked browser (or landed a CSRF) from taking the account over.
  if (!(await verifyPassword(current_password, rows[0].password_hash))) {
    // INVALID_CREDENTIALS, not UNAUTHENTICATED: the session is still perfectly
    // valid, the user just mistyped. The frontend keys on this difference and
    // must not log them out.
    return fail(res, 401, CODES.INVALID_CREDENTIALS, 'Your current password is not correct.')
  }

  await query('UPDATE users SET password_hash = $1 WHERE id = $2', [await hashPassword(new_password), req.user.id])
  return ok(res, { updated: true })
})
