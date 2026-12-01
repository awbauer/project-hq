import { blake2b } from 'blakejs';
import nacl from 'tweetnacl';
import { describe, expect, it } from 'vitest';
import { appJwt, pemToPkcs8 } from '../src/github/app';
import { sealedBox } from '../src/github/sealedbox';
import { verifyGitHub } from '../src/github/webhooks';
import { verifySlack } from '../src/notify/slack';
import { b64, hmacHex, seal, unb64, unseal } from '../src/util';

async function rsaPem() {
  const kp = (await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const pkcs8 = new Uint8Array((await crypto.subtle.exportKey('pkcs8', kp.privateKey)) as ArrayBuffer);
  return { kp, pkcs8, pem: `-----BEGIN PRIVATE KEY-----\n${b64(pkcs8)}\n-----END PRIVATE KEY-----` };
}

describe('GitHub App JWT', () => {
  it('signs a verifiable RS256 JWT from a PKCS#8 key', async () => {
    const { kp, pem } = await rsaPem();
    const jwt = await appJwt('123', pem, 1_700_000_000);
    const [h, p, s] = jwt.split('.');
    expect(JSON.parse(new TextDecoder().decode(unb64(p!)))).toEqual({
      iat: 1_700_000_000 - 60,
      exp: 1_700_000_000 + 540,
      iss: '123',
    });
    const ok = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      kp.publicKey,
      unb64(s!),
      new TextEncoder().encode(`${h}.${p}`),
    );
    expect(ok).toBe(true);
  });
  it('accepts GitHub\'s PKCS#1 "RSA PRIVATE KEY" format', async () => {
    const { pkcs8 } = await rsaPem();
    // PKCS#8 = SEQ { INT 0, AlgId, OCTET STRING { PKCS#1 } }: the PKCS#1 body is the trailing OCTET STRING.
    const inner = pkcs8.slice(26);
    const pem1 = `-----BEGIN RSA PRIVATE KEY-----\n${b64(inner)}\n-----END RSA PRIVATE KEY-----`;
    expect(Array.from(pemToPkcs8(pem1))).toEqual(Array.from(pkcs8));
    await expect(appJwt('1', pem1)).resolves.toMatch(/^ey/);
  });
});

describe('signatures', () => {
  it('verifies GitHub webhook HMACs', async () => {
    const body = '{"a":1}';
    const sig = `sha256=${await hmacHex('s3cret', body)}`;
    expect(await verifyGitHub('s3cret', body, sig)).toBe(true);
    expect(await verifyGitHub('s3cret', body + ' ', sig)).toBe(false);
    expect(await verifyGitHub('s3cret', body, null)).toBe(false);
  });
  it('verifies Slack signatures and rejects stale timestamps', async () => {
    const ts = '1700000000';
    const sig = `v0=${await hmacHex('slk', `v0:${ts}:a=b`)}`;
    expect(await verifySlack('slk', ts, 'a=b', sig, 1_700_000_010)).toBe(true);
    expect(await verifySlack('slk', ts, 'a=b', sig, 1_700_009_999)).toBe(false);
    expect(await verifySlack('slk', ts, 'a=c', sig, 1_700_000_010)).toBe(false);
  });
});

describe('secrets', () => {
  it('sealed boxes open with the recipient key (GitHub Actions secrets)', () => {
    const recipient = nacl.box.keyPair();
    const sealed = sealedBox(new TextEncoder().encode('hunter2'), recipient.publicKey);
    const epk = sealed.slice(0, 32);
    const nonceIn = new Uint8Array(64);
    nonceIn.set(epk, 0);
    nonceIn.set(recipient.publicKey, 32);
    const opened = nacl.box.open(sealed.slice(32), blake2b(nonceIn, undefined, 24), epk, recipient.secretKey);
    expect(new TextDecoder().decode(opened!)).toBe('hunter2');
  });
  it('round-trips user tokens at rest', async () => {
    const s = await seal('k', 'gho_abc');
    expect(s).not.toContain('gho_abc');
    expect(await unseal('k', s)).toBe('gho_abc');
    await expect(unseal('other', s)).rejects.toThrow();
  });
});
