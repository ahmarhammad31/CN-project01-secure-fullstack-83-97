// Builds the Express application. It deliberately does NOT call listen() -
// server.js does that - so the same app can be started on a different port or
// driven directly by a test without opening a socket.
//
// The order of the middleware below is not cosmetic. Each layer only protects
// what is registered after it, so security headers go on first and the error
// handler goes on last.

import express from 'express'
import helmet from 'helmet'
import morgan from 'morgan'
import cookieParser from 'cookie-parser'

import { healthRouter } from './routes/health.js'
import { authRouter } from './routes/auth.js'
import { donorsRouter } from './routes/donors.js'
import { adminRouter } from './routes/admin.js'
import { fail, CODES } from './utils/respond.js'
import { isUnavailable } from './db.js'

export function createApp() {
  const app = express()

  // 1. Behind exactly one reverse proxy (Nginx on VM1, or the Nginx container
  //    in Part 5). With this, req.ip is the client address Nginx put in
  //    X-Forwarded-For and req.protocol is the https the browser really used,
  //    instead of VM1's address and plain http.
  //    The number matters: `1` means "trust one hop". `true` would trust the
  //    whole X-Forwarded-For chain, and since any client can send that header,
  //    anyone could then forge their own source address in our logs.
  app.set('trust proxy', 1)

  // No ETag on API responses. Everything here is Cache-Control: no-store, so
  // an entity tag only invites a conditional request that could be answered
  // with an empty 304 - and the frontend always expects a JSON envelope.
  app.set('etag', false)

  // 2. Security headers before anything can answer. helmet() sets
  //    X-Content-Type-Options: nosniff (the browser must not guess that a JSON
  //    body is HTML), X-Frame-Options: SAMEORIGIN / frame-ancestors (no
  //    clickjacking), Referrer-Policy, a restrictive Content-Security-Policy,
  //    and it removes the X-Powered-By: Express banner that tells an attacker
  //    what to look up.
  app.use(helmet())

  // 3. One access-log line per request, with the client IP that step 1 made
  //    correct. Method, path, status and duration only - never a body, never
  //    a cookie, never a token: logs are read by more people than data is.
  app.use(morgan(':remote-addr :method :url :status :response-time ms'))

  // 4. Nothing this API returns may be cached. Responses are per-session and
  //    some contain personal data; a shared cache (or the browser's back/
  //    forward cache) holding a previous user's donor list would be a leak.
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store')
    next()
  })

  // 5. JSON body parsing, capped at 10 kb. The cap is a denial-of-service
  //    control: without it a single request could ask the process to buffer a
  //    gigabyte of memory.
  //    type: () => true  - parse the body whatever Content-Type claims, so a
  //    malformed body is answered with 400 INVALID_JSON instead of being
  //    silently ignored (which would turn into a confusing validation error).
  //    strict: false     - accept any JSON value, so that `[]`, `5` or `null`
  //    reach our own check below and get the exact "must be a JSON object"
  //    message rather than body-parser's generic parse failure.
  app.use(express.json({ limit: '10kb', type: () => true, strict: false }))

  // 6. A body that parsed but is not a JSON object. Handlers index into the
  //    body, so an array or a bare number must be refused here, once.
  app.use((req, res, next) => {
    if (req.body === undefined) return next() // no body at all is fine
    if (req.body === null || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return fail(res, 400, CODES.INVALID_JSON, 'Request body must be a JSON object.')
    }
    return next()
  })

  // 7. Reads the Cookie header into req.cookies. Unsigned on purpose: the
  //    value is a JWT that already carries its own signature, so a second
  //    cookie signature would add nothing.
  app.use(cookieParser())

  // 8. The API itself, versioned, exactly as the PDF requires.
  app.use('/api/v1/health', healthRouter)
  app.use('/api/v1/auth', authRouter)
  app.use('/api/v1/donors', donorsRouter)
  app.use('/api/v1/admin', adminRouter)

  // 9. Anything else, any method: a JSON 404 in the same envelope. Without
  //    this, Express would send its own HTML page and the frontend's
  //    res.json() would fail on it.
  app.use((req, res) => fail(res, 404, CODES.NOT_FOUND, 'Unknown route.'))

  // 10. The error handler, last, so it catches everything above. Express 5
  //     forwards rejected promises from async handlers here automatically.
  app.use(errorHandler)

  return app
}

// Express recognises an error handler by its FOUR parameters. `next` is only
// used in the headers-already-sent case below, but it must be declared either
// way or this would be registered as ordinary middleware and never run.
function errorHandler(err, req, res, next) {
  // Body-parser failures, tagged by its own `type` field.
  if (err?.type === 'entity.too.large') {
    return fail(res, 413, CODES.PAYLOAD_TOO_LARGE, 'Request body is too large.')
  }
  if (err?.type === 'entity.parse.failed') {
    return fail(res, 400, CODES.INVALID_JSON, 'Request body is not valid JSON.')
  }

  // PostgreSQL unreachable: stopped, restarting, or blocked by the firewall.
  // This is a 503 "come back later", not a 500 "the code is broken", and it is
  // the answer Part 6's fault injection should produce.
  if (isUnavailable(err)) {
    console.error('[error] database unavailable:', err.message)
    return fail(res, 503, CODES.DATABASE_UNAVAILABLE, 'The database is unavailable.')
  }

  // Everything else. The full error - including the stack and any SQL text -
  // is logged on the server where only an administrator sees it. The client
  // gets one fixed sentence: a stack trace or a database message would hand an
  // attacker the file layout, the library versions and the table names.
  console.error('[error]', err)
  if (res.headersSent) return next(err)
  return fail(res, 500, CODES.INTERNAL_ERROR, 'Something went wrong.')
}
