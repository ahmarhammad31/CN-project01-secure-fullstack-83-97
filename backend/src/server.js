// Starts the HTTP server. Everything else lives in app.js.

import { createApp } from './app.js'
import { config } from './config.js'
import { pool } from './db.js'

const app = createApp()

// Bind to ONE address, not to every interface.
//  - locally        127.0.0.1       reachable from this machine only
//  - on VM2         192.168.83.20   the lab adapter only, so the NAT adapter
//                                   does not expose the API to the internet
//  - inside Docker  0.0.0.0         the container's own namespace, published
//                                   nowhere by the compose file
// This is the first layer of defence; UFW (Part 4) is the second.
const server = app.listen(config.port, config.bindHost, () => {
  // One line, and not a single secret in it. Not the database password, not
  // JWT_SECRET, not ENCRYPTION_KEY - start-up output ends up in journalctl,
  // in CI logs and in screenshots.
  console.log(
    `[api] listening on http://${config.bindHost}:${config.port}/api/v1 ` +
      `(db ${config.db.host}:${config.db.port}/${config.db.database}, ` +
      `cookie Secure=${config.cookieSecure}, token ${config.jwtExpiresSeconds}s)`,
  )
})

// systemd sends SIGTERM on `systemctl restart/stop`, and Docker on
// `docker stop`. Without this the process would be killed mid-request and
// PostgreSQL would be left to time out the open connections.
async function shutdown(signal) {
  console.log(`[api] ${signal} received, shutting down`)
  // Stop accepting new connections, let the ones in flight finish...
  server.close(async () => {
    // ...then hand the pooled database connections back cleanly.
    await pool.end().catch((err) => console.error('[api] pool close failed:', err.message))
    process.exit(0)
  })
  // A client holding a keep-alive connection open must not block the restart
  // for ever.
  setTimeout(() => {
    console.error('[api] forced exit after 10s')
    process.exit(1)
  }, 10_000).unref()
}

process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))
