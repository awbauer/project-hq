/** libsodium crypto_box_seal, for GitHub Actions secrets: ephemeral X25519 key + XSalsa20-Poly1305, nonce = blake2b(epk || pk). */
import { blake2b } from 'blakejs';
import nacl from 'tweetnacl';
import { b64, unb64 } from '../util';

export function sealedBox(message: Uint8Array, recipientPk: Uint8Array): Uint8Array {
  const eph = nacl.box.keyPair();
  const nonceInput = new Uint8Array(64);
  nonceInput.set(eph.publicKey, 0);
  nonceInput.set(recipientPk, 32);
  const nonce = blake2b(nonceInput, undefined, 24);
  const ct = nacl.box(message, nonce, recipientPk, eph.secretKey);
  const out = new Uint8Array(32 + ct.length);
  out.set(eph.publicKey, 0);
  out.set(ct, 32);
  return out;
}

export function encryptSecret(value: string, publicKeyB64: string): string {
  return b64(sealedBox(new TextEncoder().encode(value), unb64(publicKeyB64)));
}
