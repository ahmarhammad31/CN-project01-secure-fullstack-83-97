// Creates (or resets) the one admin account.
//
//   npm run seed
//
// Reads ADMIN_EMAIL and ADMIN_PASSWORD from the environment. There is no
// endpoint that can grant the admin role - POST /auth/register always writes
// 'user' - so this script is deliberately the only path to an administrator,
// and it needs shell access on the machine to run.
//
// Idempotent: run it as often as you like. An existing account has its
// password reset and its role set to 'admin'; a missing one is created.
// It prints the email address and never the password.

import { pool, query } from '../src/db.js'
import { hashPassword } from '../src/middleware/auth.js'

const email = (process.env.ADMIN_EMAIL ?? '').trim().toLowerCase()
const password = process.env.ADMIN_PASSWORD ?? ''

const problems = []
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) problems.push('ADMIN_EMAIL must be a valid email address')
// The same rules the API enforces. The admin account is the most valuable one
// in the system, so it must not be the one place a weak password slips in.
if (password.length < 8 || password.length > 72 || Buffer.byteLength(password, 'utf8') > 72) {
  problems.push('ADMIN_PASSWORD must be 8 to 72 characters')
} else if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
  problems.push('ADMIN_PASSWORD must contain at least one letter and one digit')
}

if (problems.length > 0) {
  console.error('Cannot seed the admin account:')
  for (const problem of problems) console.error(`  - ${problem}`)
  process.exit(1)
}

try {
  // The same bcrypt helper, and therefore the same cost 12, that the API uses,
  // so this hash verifies at login exactly like a registered user's.
  const passwordHash = await hashPassword(password)

  // One statement, so there is no window between "does it exist?" and the
  // write. ON CONFLICT keys on the UNIQUE index on users.email.
  const { rows } = await query(
    `INSERT INTO users (name, email, password_hash, role)
     VALUES ($1, $2, $3, 'admin')
     ON CONFLICT (email) DO UPDATE
       SET password_hash = EXCLUDED.password_hash,
           role = 'admin'
     RETURNING id, email, role, (xmax = 0) AS created`,
    ['Lab Admin', email, passwordHash],
  )

  const row = rows[0]
  // Only the email address is printed. No interpolated value in this file
  // mentions a password, so a grep over the logging statements stays clean.
  console.log(`[seed] admin ${row.created ? 'created' : 'reset'}: ${row.email} (id ${row.id}, role ${row.role})`)
  console.log('[seed] the credential was not printed; it came from ADMIN_PASSWORD.')
} catch (err) {
  console.error('[seed] failed:', err.message)
  process.exitCode = 1
} finally {
  await pool.end()
}
