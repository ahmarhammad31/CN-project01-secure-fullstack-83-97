// Which IP address /health should report.
//
// The PDF uses /api/v1/health to prove *which tier answered*: reaching it
// through Nginx on VM1 must show VM2's hostname and VM2's lab IP. So the
// address has to be the one on the lab adapter (192.168.83.20), not the NAT
// adapter's DHCP address and not loopback.
//
// Deliberately NOT gethostbyname(gethostname()) (or Node's dns.lookup of
// os.hostname()): on a stock Ubuntu Server, /etc/hosts maps the hostname to
// 127.0.1.1, so that technique reports a loopback address and proves nothing.
// Reading the interfaces directly is what the PDF's evidence needs.

import os from 'node:os'
import { config } from '../config.js'

export function labIp() {
  // An explicit HOST_IP always wins: on a VM with several addresses it removes
  // all guesswork from the screenshot in the report.
  if (config.hostIp) return config.hostIp

  const addresses = Object.values(os.networkInterfaces())
    .flat()
    .filter((iface) => iface && iface.family === 'IPv4' && !iface.internal)
    .map((iface) => iface.address)

  // Prefer the lab subnet (192.168.) over the NAT adapter's 10.0.2.x.
  return addresses.find((address) => address.startsWith(config.labSubnetPrefix)) ?? addresses[0] ?? '127.0.0.1'
}

export const hostname = () => os.hostname()
