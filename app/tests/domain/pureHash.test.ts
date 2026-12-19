import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';

import {
  canonicalJson,
  hashCanonicalSync,
  sha256HexSync,
  utf8Bytes,
} from '../../src/domain/rightswindow/pureHash';

describe('pureHash (SHA-256 & Canonical JSON)', () => {
  it('matches NIST FIPS 180-4 SHA-256 vectors and Node node:crypto byte-for-byte', () => {
    const vectors = [
      '',
      'abc',
      'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq',
      'a'.repeat(1000),
      'RightsWindow 4D Proof — €1,400,000 🚀 日本語 DACH→EU',
      'boundary-55-bytes-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      'boundary-56-bytes-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      'boundary-64-bytes-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    ];

    assert.equal(
      sha256HexSync(''),
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    assert.equal(
      sha256HexSync('abc'),
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );

    for (const input of vectors) {
      const nodeDigest = crypto.createHash('sha256').update(input, 'utf8').digest('hex');
      assert.equal(sha256HexSync(input), nodeDigest, `Mismatch for input length ${input.length}`);
    }
  });

  it('encodes lone UTF-16 surrogates identically to Node Buffer UTF-8 (U+FFFD)', () => {
    const loneHigh = 'prefix\uD800suffix';
    const loneLow = 'prefix\uDC00suffix';
    for (const sample of [loneHigh, loneLow]) {
      assert.deepEqual(utf8Bytes(sample), Array.from(Buffer.from(sample, 'utf8')));
      const nodeDigest = crypto.createHash('sha256').update(sample, 'utf8').digest('hex');
      assert.equal(sha256HexSync(sample), nodeDigest);
    }
  });

  it('produces identical canonical JSON and digests regardless of object key insertion order', () => {
    const objA = {
      z: 1,
      a: { d: true, b: [1, undefined, -0, null, 'ok'], c: undefined },
      m: 'rights',
    };
    const objB = {
      a: { b: [1, undefined, 0, null, 'ok'], d: true },
      m: 'rights',
      z: 1,
    };

    assert.equal(canonicalJson(objA), canonicalJson(objB));
    assert.equal(canonicalJson(objA), '{"a":{"b":[1,null,0,null,"ok"],"d":true},"m":"rights","z":1}');
    assert.equal(hashCanonicalSync(objA), hashCanonicalSync(objB));
  });

  it('rejects non-finite numbers and unsupported types in canonicalJson', () => {
    assert.throws(() => canonicalJson(Number.NaN), /Non-finite/);
    assert.throws(() => canonicalJson(Number.POSITIVE_INFINITY), /Non-finite/);
    assert.throws(() => canonicalJson({ x: Number.NEGATIVE_INFINITY }), /Non-finite/);
    assert.throws(() => canonicalJson(() => 1), /Unsupported type/);
  });

  it('handles multi-block payloads (> 10 KB) identically to Node crypto', () => {
    const large = JSON.stringify({
      items: Array.from({ length: 300 }, (_, i) => ({ id: `asset-${i}`, budget: i * 12_500 })),
    });
    assert.ok(large.length > 10_000);
    assert.equal(
      sha256HexSync(large),
      crypto.createHash('sha256').update(large, 'utf8').digest('hex'),
    );
  });

  it('preserves array element order while sorting nested object keys inside arrays', () => {
    const a = [{ b: 1, a: 2 }, { d: 3, c: 4 }];
    const b = [{ a: 2, b: 1 }, { c: 4, d: 3 }];
    const swapped = [{ c: 4, d: 3 }, { a: 2, b: 1 }];
    assert.equal(hashCanonicalSync(a), hashCanonicalSync(b));
    assert.notEqual(hashCanonicalSync(a), hashCanonicalSync(swapped));
  });
});
