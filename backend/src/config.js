// Every setting the API needs, read from the environment exactly once and
// validated here. Nothing else in the code reads process.env.
//
// Two security rules drive this file:
//  1. Secrets come from the environment only (PDF Part 1). There is no default
//     for JWT_SECRET, ENCRYPTION_KEY or DB_PASSWORD, so the API cannot start
//     with a guessable built-in key the way so many projects do.
//  2. Fail fast and loudly. A misconfigured deploy must refuse to start, not
//     run with a weak key - a 15-second outage is cheap, a silently insecure
//     service is not. The message names the variable but never prints a value.

import 'dotenv/config'

const problems = []

function required(name) {
  const value = process.env[name]
  if (value === undefined || value.trim() === '') {
    problems.push(`${name} is required`)
    return ''
  }
  return value
}

function integer(name, fallback) {
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === '') return fallback
  // Digits only: Number(' 12abc') and parseInt('12abc') both hide typos.
  if (!/^[0-9]+$/.test(raw.trim())) {
    problems.push(`${name} must be a positive integer`)
    return fallback
  }
  return Number(raw.trim())
}

const PORT = integer('PORT', 8000)
const BIND_HOST = process.env.BIND_HOST?.trim() || '127.0.0.1'
const HOST_IP = process.env.HOST_IP?.trim() || ''
const LAB_SUBNET_PREFIX = process.env.LAB_SUBNET_PREFIX?.trim() || '192.168.'

const DB_HOST = process.env.DB_HOST?.trim() || '127.0.0.1'
const DB_PORT = integer('DB_PORT', 5432)
const DB_USER = required('DB_USER')
const DB_PASSWORD = required('DB_PASSWORD')
const DB_NAME = required('DB_NAME')

// A short secret can be brute-forced offline from one captured token, and
// whoever recovers it can sign a token with "role":"admin".
const JWT_SECRET = required('JWT_SECRET')
if (JWT_SECRET && JWT_SECRET.length < 32) problems.push('JWT_SECRET must be at least 32 characters')
const JWT_EXPIRES_SECONDS = integer('JWT_EXPIRES_SECONDS', 900)
if (JWT_EXPIRES_SECONDS < 1) problems.push('JWT_EXPIRES_SECONDS must be at least 1')

// AES-256 means a 256-bit key: exactly 32 bytes, no more and no less. Node
// would throw deep inside createCipheriv on the first request otherwise, so it
// is checked here where the error can name the variable.
const ENCRYPTION_KEY_B64 = required('ENCRYPTION_KEY')
let ENCRYPTION_KEY = Buffer.alloc(0)
if (ENCRYPTION_KEY_B64) {
  // Buffer.from ignores invalid base64 characters instead of throwing, so the
  // length check below is what actually catches a malformed value.
  ENCRYPTION_KEY = Buffer.from(ENCRYPTION_KEY_B64, 'base64')
  if (ENCRYPTION_KEY.length !== 32) {
    problems.push('ENCRYPTION_KEY must be base64 of exactly 32 bytes (openssl rand -base64 32)')
  }
}

// Secure defaults to ON. Only the literal string "false" turns it off, and
// only plain-http local development should ever do that: without Secure the
// browser will send the session cookie over an unencrypted connection.
const COOKIE_SECURE = process.env.COOKIE_SECURE !== 'false'

// Optional. The email of a shared demo account whose password is published on
// the login page. When set, that account cannot change its own password, so one
// visitor cannot lock out the rest. Empty (the default) means no demo account.
const DEMO_EMAIL = process.env.DEMO_EMAIL?.trim().toLowerCase() || ''

if (problems.length > 0) {
  console.error('Configuration error - the API will not start:')
  for (const problem of problems) console.error(`  - ${problem}`)
  console.error('See backend/.env.example. Values are never printed by this program.')
  process.exit(1)
}

export const config = {
  port: PORT,
  bindHost: BIND_HOST,
  hostIp: HOST_IP,
  labSubnetPrefix: LAB_SUBNET_PREFIX,
  db: { host: DB_HOST, port: DB_PORT, user: DB_USER, password: DB_PASSWORD, database: DB_NAME },
  jwtSecret: JWT_SECRET,
  jwtExpiresSeconds: JWT_EXPIRES_SECONDS,
  encryptionKey: ENCRYPTION_KEY,
  cookieSecure: COOKIE_SECURE,
  demoEmail: DEMO_EMAIL,
  bcryptRounds: 12, // PDF Part 1 / DESIGN.md section 3. Deliberately slow.
}
