// Encryption at rest for the one sensitive field in the form: the phone
// number (PDF Part 1, "at least one sensitive field ... encrypted at rest with
// an authenticated cipher such as AES-256-GCM").
//
// Stored format:  v1:<iv base64>:<auth tag base64>:<ciphertext base64>
//
// Why GCM and not, say, AES-CBC: GCM is *authenticated*. It produces a 16-byte
// tag over the ciphertext, and decryption fails if a single bit of the stored
// value was changed. With CBC an attacker who can write to the database can
// flip bits in the ciphertext and the application happily decrypts garbage -
// or worse, a value the attacker chose. Here, tampering throws.
//
// Why a fresh IV every time: with AES-GCM, reusing an (key, IV) pair is
// catastrophic - two messages encrypted under the same pair leak their XOR and
// the authentication key itself. 12 random bytes per encryption is the
// standard construction, and it is why saving the same phone number twice
// produces two completely different ciphertexts.
//
// The key never appears in this file, in a log line or in a response: it is
// read from ENCRYPTION_KEY once, at startup, by config.js.

import crypto from 'node:crypto'
import { config } from './config.js'

const VERSION = 'v1' // a version tag, so the format can change without guessing
const IV_BYTES = 12 // 96 bits: the size GCM is designed around

/** @param {string} plaintext @returns {string} the storable v1:... string */
export function encryptPhone(plaintext) {
  const iv = crypto.randomBytes(IV_BYTES) // fresh per encryption, never reused
  const cipher = crypto.createCipheriv('aes-256-gcm', config.encryptionKey, iv)
  const ciphertext = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `${VERSION}:${iv.toString('base64')}:${tag.toString('base64')}:${ciphertext.toString('base64')}`
}

/**
 * @param {string} stored
 * @returns {string} the phone number
 * @throws if the key is wrong, the value was tampered with, or the format is
 *   not recognised. It must throw: returning a placeholder or an empty string
 *   would quietly hide a corrupted database or an attack. The error handler
 *   turns it into a 500 and logs it server-side.
 */
export function decryptPhone(stored) {
  const parts = String(stored).split(':')
  if (parts.length !== 4 || parts[0] !== VERSION) {
    throw new Error('phone_enc is not in the expected v1:iv:tag:ciphertext format')
  }
  const [, ivB64, tagB64, ciphertextB64] = parts
  const decipher = crypto.createDecipheriv('aes-256-gcm', config.encryptionKey, Buffer.from(ivB64, 'base64'))
  // final() verifies this tag and throws "Unsupported state or unable to
  // authenticate data" if the ciphertext, the IV, the tag or the key is wrong.
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'))
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextB64, 'base64')),
    decipher.final(),
  ]).toString('utf8')
}
