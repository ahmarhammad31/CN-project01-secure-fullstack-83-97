// The only place that talks to PostgreSQL.
//
// Security rule for the whole file: every value that came from a request is
// passed as a numbered parameter ($1, $2, ...). The SQL text is always a
// constant written by hand. No query is ever built by joining strings or by
// interpolating into a template literal, so there is nothing an input like
// `' OR 1=1 --` can break out of - the driver sends the statement and the
// values separately and the server never parses user data as SQL.

import pg from 'pg'
import { config } from './config.js'

export const pool = new pg.Pool({
  host: config.db.host, // an IPv4 literal, so this is a real TCP connection
  port: config.db.port,
  user: config.db.user,
  password: config.db.password,
  database: config.db.database,
  // Answer quickly when PostgreSQL is down instead of hanging the request (and
  // the /health probe) until the OS gives up.
  connectionTimeoutMillis: 3000,
  max: 10,
})

// An idle pooled connection can fail at any time - PostgreSQL restarting, the
// network dropping, an admin running `pg_terminate_backend`. That surfaces as
// an 'error' event on the Pool, and an unhandled 'error' event terminates the
// Node process. Without this listener, stopping PostgreSQL would take the API
// down with it instead of producing the 503 the spec asks for.
pool.on('error', (err) => {
  console.error('[db] idle client error:', err.message)
})

/** Run a parameterised statement. `params` are values, never SQL. */
export function query(text, params) {
  return pool.query(text, params)
}

// Postgres error classes that mean "the database is not reachable" rather than
// "your statement was wrong". These become 503, everything else becomes 500.
const UNREACHABLE_SQLSTATE = new Set([
  '08000', '08001', '08003', '08004', '08006', '08007', '08P01', // connection exceptions
  '57P01', '57P02', '57P03', // admin shutdown / crash shutdown / cannot connect now
  '53300', // too many connections
])
const UNREACHABLE_SYSCALL = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EPIPE',
])

/** True when the failure is "no database", not "bad query". */
export function isUnavailable(err) {
  if (!err) return false
  if (UNREACHABLE_SQLSTATE.has(err.code) || UNREACHABLE_SYSCALL.has(err.code)) return true
  // pg's own pool timeout has no code, only this message.
  return typeof err.message === 'string' && err.message.includes('timeout exceeded when trying to connect')
}

/** Postgres raises 23505 when a UNIQUE constraint is violated. */
export const isUniqueViolation = (err) => err?.code === '23505'

/**
 * Cheap liveness probe for GET /health. Never throws and never waits longer
 * than three seconds, so /health still answers fast when the database is gone
 * - that is the whole point of the endpoint in the PDF.
 */
export async function databaseReachable() {
  let timer
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('health check timed out')), 3000)
    })
    await Promise.race([pool.query('SELECT 1'), timeout])
    return true
  } catch (err) {
    console.error('[db] health check failed:', err.message)
    return false
  } finally {
    clearTimeout(timer) // otherwise the timer keeps the event loop alive
  }
}
