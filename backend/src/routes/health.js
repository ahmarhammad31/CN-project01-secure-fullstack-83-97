// GET /api/v1/health - the probe the whole project leans on.
//
// Reaching it through Nginx on VM1 and seeing VM2's hostname and lab IP is the
// evidence that the request really crossed the private network to the second
// machine (PDF Part 1). `database` then says whether the third tier answered.
//
// It is deliberately unauthenticated - a monitoring probe has no cookie - so
// it must not leak anything: no versions, no connection string, no error text.
// Hostname and lab IP are things anyone already on the lab network knows.

import { Router } from 'express'
import { databaseReachable } from '../db.js'
import { hostname, labIp } from '../utils/network.js'
import { ok } from '../utils/respond.js'

export const healthRouter = Router()

healthRouter.get('/', async (req, res) => {
  // Still 200 with status "ok" when the database is down: the question this
  // endpoint answers is "did the API answer, and what does it see?". A 503
  // here would be indistinguishable from Nginx failing to reach VM2 at all,
  // which is exactly the distinction Part 6 asks us to diagnose.
  const database = await databaseReachable()
  return ok(res, { status: 'ok', hostname: hostname(), ip: labIp(), database })
})
