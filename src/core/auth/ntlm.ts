import { createHmac, randomBytes } from "node:crypto";

const NTLM_SIGNATURE = Buffer.from("NTLMSSP\0", "ascii");

export const NTLM_FLAGS = {
  NEGOTIATE_UNICODE: 0x00000001,
  NEGOTIATE_OEM: 0x00000002,
  REQUEST_TARGET: 0x00000004,
  NEGOTIATE_NTLM: 0x00000200,
  NEGOTIATE_OEM_DOMAIN_SUPPLIED: 0x00001000,
  NEGOTIATE_OEM_WORKSTATION_SUPPLIED: 0x00002000,
  NEGOTIATE_ALWAYS_SIGN: 0x00008000,
  TARGET_TYPE_DOMAIN: 0x00010000,
  TARGET_TYPE_SERVER: 0x00020000,
  NEGOTIATE_EXTENDED_SESSIONSECURITY: 0x00080000,
  NEGOTIATE_TARGET_INFO: 0x00800000,
  NEGOTIATE_VERSION: 0x02000000,
  NEGOTIATE_128: 0x20000000,
  NEGOTIATE_56: 0x80000000,
} as const;

export const NTLM_AV_ID = {
  EOL: 0x0000,
  NB_COMPUTER_NAME: 0x0001,
  NB_DOMAIN_NAME: 0x0002,
  DNS_COMPUTER_NAME: 0x0003,
  DNS_DOMAIN_NAME: 0x0004,
  DNS_TREE_NAME: 0x0005,
  FLAGS: 0x0006,
  TIMESTAMP: 0x0007,
  SINGLE_HOST: 0x0008,
  TARGET_NAME: 0x0009,
  CHANNEL_BINDINGS: 0x000a,
} as const;

export interface NtlmTargetInfoPair {
  id: number;
  value: Buffer;
}

export interface NtlmType2Message {
  flags: number;
  targetName: string;
  serverChallenge: Buffer;
  serverChallengeHex: string;
  targetInfo?: Buffer;
  targetInfoPairs?: NtlmTargetInfoPair[];
  serverTimestamp?: Buffer;
}

export interface NtlmType3Options {
  clientChallenge?: Buffer;
  timestamp?: Buffer | Date;
}

/**
 * Pure TypeScript RFC 1320 MD4 implementation.
 * Required for NTLM password hashing because OpenSSL 3 disables legacy MD4 by default.
 */
export function md4(input: Uint8Array | Buffer | string): Buffer {
  const message =
    typeof input === "string"
      ? Buffer.from(input, "utf8")
      : Buffer.from(input.buffer, input.byteOffset, input.byteLength);

  const bitLen = BigInt(message.length) * 8n;
  const padZeroBytes = (55 - (message.length % 64) + 64) % 64;
  const padded = Buffer.alloc(message.length + 1 + padZeroBytes + 8);
  message.copy(padded, 0);
  padded[message.length] = 0x80;
  padded.writeBigUInt64LE(bitLen, padded.length - 8);

  let a = 0x67452301;
  let b = 0xefcdab89;
  let c = 0x98badcfe;
  let d = 0x10325476;

  const rotl = (x: number, n: number): number => (x << n) | (x >>> (32 - n));
  const f = (x: number, y: number, z: number): number => (x & y) | (~x & z);
  const g = (x: number, y: number, z: number): number =>
    (x & y) | (x & z) | (y & z);
  const h = (x: number, y: number, z: number): number => x ^ y ^ z;

  const x = new Uint32Array(16);

  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) {
      x[i] = padded.readUInt32LE(offset + i * 4);
    }

    const aa = a;
    const bb = b;
    const cc = c;
    const dd = d;

    // Round 1
    const r1Shifts = [3, 7, 11, 19] as const;
    for (let i = 0; i < 16; i++) {
      const k = i;
      const s = r1Shifts[i % 4]!;
      const xk = x[k] ?? 0;
      if (i % 4 === 0) a = rotl((a + f(b, c, d) + xk) | 0, s);
      else if (i % 4 === 1) d = rotl((d + f(a, b, c) + xk) | 0, s);
      else if (i % 4 === 2) c = rotl((c + f(d, a, b) + xk) | 0, s);
      else b = rotl((b + f(c, d, a) + xk) | 0, s);
    }

    // Round 2
    const r2Order = [0, 4, 8, 12, 1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15] as const;
    const r2Shifts = [3, 5, 9, 13] as const;
    for (let i = 0; i < 16; i++) {
      const k = r2Order[i]!;
      const s = r2Shifts[i % 4]!;
      const xk = x[k] ?? 0;
      if (i % 4 === 0) a = rotl((a + g(b, c, d) + xk + 0x5a827999) | 0, s);
      else if (i % 4 === 1) d = rotl((d + g(a, b, c) + xk + 0x5a827999) | 0, s);
      else if (i % 4 === 2) c = rotl((c + g(d, a, b) + xk + 0x5a827999) | 0, s);
      else b = rotl((b + g(c, d, a) + xk + 0x5a827999) | 0, s);
    }

    // Round 3
    const r3Order = [0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15] as const;
    const r3Shifts = [3, 9, 11, 15] as const;
    for (let i = 0; i < 16; i++) {
      const k = r3Order[i]!;
      const s = r3Shifts[i % 4]!;
      const xk = x[k] ?? 0;
      if (i % 4 === 0) a = rotl((a + h(b, c, d) + xk + 0x6ed9eba1) | 0, s);
      else if (i % 4 === 1) d = rotl((d + h(a, b, c) + xk + 0x6ed9eba1) | 0, s);
      else if (i % 4 === 2) c = rotl((c + h(d, a, b) + xk + 0x6ed9eba1) | 0, s);
      else b = rotl((b + h(c, d, a) + xk + 0x6ed9eba1) | 0, s);
    }

    a = (a + aa) | 0;
    b = (b + bb) | 0;
    c = (c + cc) | 0;
    d = (d + dd) | 0;
  }

  const out = Buffer.alloc(16);
  out.writeUInt32LE(a >>> 0, 0);
  out.writeUInt32LE(b >>> 0, 4);
  out.writeUInt32LE(c >>> 0, 8);
  out.writeUInt32LE(d >>> 0, 12);
  return out;
}

/**
 * Computes the NTLM v1 password hash: MD4(UTF-16LE(password)).
 */
export function ntlmHash(password: string): Buffer {
  return md4(Buffer.from(password, "utf16le"));
}

function hmacMd5(key: Buffer, data: Buffer): Buffer {
  return createHmac("md5", key).update(data).digest();
}

/**
 * Computes NTOWFv2 per MS-NLMP §3.3.2:
 * HMAC_MD5(MD4(UNICODE(password)), UNICODE(Uppercase(username) + domain)).
 */
export function ntowfv2(
  password: string,
  username: string,
  domain: string,
): Buffer {
  const hash = ntlmHash(password);
  const identity = Buffer.from(username.toUpperCase() + domain, "utf16le");
  return hmacMd5(hash, identity);
}

/**
 * Converts a JS Date to an 8-byte little-endian Windows FILETIME
 * (100-nanosecond intervals since 1601-01-01T00:00:00Z).
 */
export function dateToWindowsFiletime(date: Date = new Date()): Buffer {
  const epochDiffMs = 11644473600000n;
  const ticks = (BigInt(date.getTime()) + epochDiffMs) * 10000n;
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64LE(ticks, 0);
  return buf;
}

function writeSecurityBuffer(
  target: Buffer,
  fieldOffset: number,
  length: number,
  dataOffset: number,
): void {
  target.writeUInt16LE(length, fieldOffset);
  target.writeUInt16LE(length, fieldOffset + 2);
  target.writeUInt32LE(dataOffset, fieldOffset + 4);
}

function readSecurityBuffer(
  source: Buffer,
  fieldOffset: number,
): Buffer | undefined {
  if (source.length < fieldOffset + 8) {
    return undefined;
  }
  const len = source.readUInt16LE(fieldOffset);
  const dataOffset = source.readUInt32LE(fieldOffset + 4);
  if (len === 0) {
    return Buffer.alloc(0);
  }
  if (dataOffset + len > source.length) {
    throw new Error(
      `Invalid NTLM security buffer: offset ${dataOffset} + len ${len} exceeds message size ${source.length}`,
    );
  }
  return source.subarray(dataOffset, dataOffset + len);
}

function parseTargetInfoPairs(targetInfo: Buffer): NtlmTargetInfoPair[] {
  const pairs: NtlmTargetInfoPair[] = [];
  let offset = 0;
  while (offset + 4 <= targetInfo.length) {
    const id = targetInfo.readUInt16LE(offset);
    const len = targetInfo.readUInt16LE(offset + 2);
    offset += 4;
    if (id === NTLM_AV_ID.EOL) {
      break;
    }
    if (offset + len > targetInfo.length) {
      break;
    }
    pairs.push({
      id,
      value: Buffer.from(targetInfo.subarray(offset, offset + len)),
    });
    offset += len;
  }
  return pairs;
}

/**
 * Formats an NTLM base64 message into an HTTP `Authorization` header value.
 */
export function buildNtlmAuthHeader(base64Message: string): string {
  const trimmed = base64Message.trim();
  if (/^NTLM\s+/i.test(trimmed)) {
    return trimmed;
  }
  return `NTLM ${trimmed}`;
}

/**
 * Extracts the base64 NTLM Type 2 token from a `WWW-Authenticate` header, if present.
 */
export function extractNtlmChallenge(
  wwwAuthenticateHeader: string,
): string | undefined {
  const match = /(?:^|,\s*)NTLM\s+([A-Za-z0-9+/=]+)/i.exec(wwwAuthenticateHeader);
  return match?.[1];
}

/**
 * Creates a base64-encoded NTLM Type 1 (NEGOTIATE_MESSAGE).
 */
export function createType1Message(
  domain = "",
  workstation = "",
): string {
  const domainBuf = Buffer.from(domain.toUpperCase(), "ascii");
  const workstationBuf = Buffer.from(workstation.toUpperCase(), "ascii");

  let flags =
    NTLM_FLAGS.NEGOTIATE_UNICODE |
    NTLM_FLAGS.NEGOTIATE_OEM |
    NTLM_FLAGS.REQUEST_TARGET |
    NTLM_FLAGS.NEGOTIATE_NTLM |
    NTLM_FLAGS.NEGOTIATE_ALWAYS_SIGN |
    NTLM_FLAGS.NEGOTIATE_EXTENDED_SESSIONSECURITY;

  if (domainBuf.length > 0) {
    flags |= NTLM_FLAGS.NEGOTIATE_OEM_DOMAIN_SUPPLIED;
  }
  if (workstationBuf.length > 0) {
    flags |= NTLM_FLAGS.NEGOTIATE_OEM_WORKSTATION_SUPPLIED;
  }

  const headerLength = 32;
  const totalLength = headerLength + domainBuf.length + workstationBuf.length;
  const buf = Buffer.alloc(totalLength);

  NTLM_SIGNATURE.copy(buf, 0);
  buf.writeUInt32LE(1, 8); // MessageType = 1 (Negotiate)
  buf.writeUInt32LE(flags >>> 0, 12);

  let dataOffset = headerLength;
  writeSecurityBuffer(buf, 16, domainBuf.length, domainBuf.length > 0 ? dataOffset : 0);
  if (domainBuf.length > 0) {
    domainBuf.copy(buf, dataOffset);
    dataOffset += domainBuf.length;
  }

  writeSecurityBuffer(
    buf,
    24,
    workstationBuf.length,
    workstationBuf.length > 0 ? dataOffset : 0,
  );
  if (workstationBuf.length > 0) {
    workstationBuf.copy(buf, dataOffset);
  }

  return buf.toString("base64");
}

/**
 * Parses a base64-encoded NTLM Type 2 (CHALLENGE_MESSAGE).
 * Accepts either a raw base64 payload or a full `"NTLM <base64>"` header value.
 */
export function parseType2Message(base64Challenge: string): NtlmType2Message {
  const trimmed = base64Challenge.trim();
  const token = trimmed.replace(/^NTLM\s+/i, "").trim();
  if (token.length === 0) {
    throw new Error("NTLM Type 2 challenge is empty");
  }

  const buf = Buffer.from(token, "base64");
  if (buf.length < 32) {
    throw new Error(
      `Invalid NTLM Type 2 message: expected at least 32 bytes, got ${buf.length}`,
    );
  }

  if (!buf.subarray(0, 8).equals(NTLM_SIGNATURE)) {
    throw new Error("Invalid NTLM Type 2 message: missing NTLMSSP signature");
  }

  const messageType = buf.readUInt32LE(8);
  if (messageType !== 2) {
    throw new Error(
      `Invalid NTLM message type: expected 2 (Challenge), got ${messageType}`,
    );
  }

  const flags = buf.readUInt32LE(20);
  const useUnicode = (flags & NTLM_FLAGS.NEGOTIATE_UNICODE) !== 0;

  const targetNameBuf = readSecurityBuffer(buf, 12);
  const targetName =
    targetNameBuf && targetNameBuf.length > 0
      ? targetNameBuf.toString(useUnicode ? "utf16le" : "latin1")
      : "";

  const serverChallenge = Buffer.from(buf.subarray(24, 32));
  const serverChallengeHex = serverChallenge.toString("hex");

  let targetInfo: Buffer | undefined;
  let targetInfoPairs: NtlmTargetInfoPair[] | undefined;
  let serverTimestamp: Buffer | undefined;

  if ((flags & NTLM_FLAGS.NEGOTIATE_TARGET_INFO) !== 0 && buf.length >= 48) {
    const rawTargetInfo = readSecurityBuffer(buf, 40);
    if (rawTargetInfo && rawTargetInfo.length > 0) {
      targetInfo = Buffer.from(rawTargetInfo);
      targetInfoPairs = parseTargetInfoPairs(targetInfo);
      const tsPair = targetInfoPairs.find((p) => p.id === NTLM_AV_ID.TIMESTAMP);
      if (tsPair && tsPair.value.length === 8) {
        serverTimestamp = Buffer.from(tsPair.value);
      }
    }
  }

  return {
    flags,
    targetName,
    serverChallenge,
    serverChallengeHex,
    ...(targetInfo ? { targetInfo } : {}),
    ...(targetInfoPairs ? { targetInfoPairs } : {}),
    ...(serverTimestamp ? { serverTimestamp } : {}),
  };
}

/**
 * Creates a base64-encoded NTLM Type 3 (AUTHENTICATE_MESSAGE) using NTLMv2 response calculation.
 */
export function createType3Message(
  type2Input: NtlmType2Message | string,
  username: string,
  password: string,
  domain?: string,
  workstation = "",
  options: NtlmType3Options = {},
): string {
  const type2 =
    typeof type2Input === "string"
      ? parseType2Message(type2Input)
      : type2Input;

  if (type2.serverChallenge.length !== 8) {
    throw new Error("NTLM Type 2 serverChallenge must be exactly 8 bytes");
  }

  const effectiveDomain =
    domain !== undefined ? domain : type2.targetName;

  const clientChallenge = options.clientChallenge ?? randomBytes(8);
  if (clientChallenge.length !== 8) {
    throw new Error("NTLM clientChallenge must be exactly 8 bytes");
  }

  let timestampBuf: Buffer;
  if (options.timestamp instanceof Buffer) {
    if (options.timestamp.length !== 8) {
      throw new Error("NTLM timestamp buffer must be exactly 8 bytes");
    }
    timestampBuf = options.timestamp;
  } else if (options.timestamp instanceof Date) {
    timestampBuf = dateToWindowsFiletime(options.timestamp);
  } else if (type2.serverTimestamp) {
    timestampBuf = type2.serverTimestamp;
  } else {
    timestampBuf = dateToWindowsFiletime();
  }

  // NTLMv2 response calculation (MS-NLMP §3.3.2)
  const responseKeyNT = ntowfv2(password, username, effectiveDomain);
  const responseKeyLM = responseKeyNT;

  const targetInfoBytes =
    type2.targetInfo && type2.targetInfo.length > 0
      ? type2.targetInfo
      : Buffer.alloc(4); // MsvAvEOL (0x0000, 0x0000)

  // NTLMv2_CLIENT_CHALLENGE ("temp")
  const blobHeader = Buffer.alloc(28);
  blobHeader[0] = 0x01; // RespType
  blobHeader[1] = 0x01; // HiRespType
  // Bytes 2..7: Reserved1 (2 bytes) + Reserved2 (4 bytes) = 0
  timestampBuf.copy(blobHeader, 8);
  clientChallenge.copy(blobHeader, 16);
  // Bytes 24..27: Reserved3 (4 bytes) = 0

  const blobTrailer = Buffer.alloc(4); // Reserved4 = 0
  const temp = Buffer.concat([blobHeader, targetInfoBytes, blobTrailer]);

  const ntProofStr = hmacMd5(
    responseKeyNT,
    Buffer.concat([type2.serverChallenge, temp]),
  );
  const ntChallengeResponse = Buffer.concat([ntProofStr, temp]);

  const lmChallengeResponse = Buffer.concat([
    hmacMd5(
      responseKeyLM,
      Buffer.concat([type2.serverChallenge, clientChallenge]),
    ),
    clientChallenge,
  ]);

  const useUnicode = (type2.flags & NTLM_FLAGS.NEGOTIATE_UNICODE) !== 0;
  const encoding: BufferEncoding = useUnicode ? "utf16le" : "latin1";

  const domainBuf = Buffer.from(effectiveDomain, encoding);
  const userBuf = Buffer.from(username, encoding);
  const workstationBuf = Buffer.from(workstation, encoding);
  const encryptedSessionKeyBuf = Buffer.alloc(0);

  let negotiateFlags =
    (useUnicode ? NTLM_FLAGS.NEGOTIATE_UNICODE : NTLM_FLAGS.NEGOTIATE_OEM) |
    NTLM_FLAGS.REQUEST_TARGET |
    NTLM_FLAGS.NEGOTIATE_NTLM |
    NTLM_FLAGS.NEGOTIATE_ALWAYS_SIGN |
    NTLM_FLAGS.NEGOTIATE_EXTENDED_SESSIONSECURITY;

  if (type2.targetInfo && type2.targetInfo.length > 0) {
    negotiateFlags |= NTLM_FLAGS.NEGOTIATE_TARGET_INFO;
  }

  const headerLength = 64;
  const totalLength =
    headerLength +
    domainBuf.length +
    userBuf.length +
    workstationBuf.length +
    lmChallengeResponse.length +
    ntChallengeResponse.length +
    encryptedSessionKeyBuf.length;

  const msg = Buffer.alloc(totalLength);
  NTLM_SIGNATURE.copy(msg, 0);
  msg.writeUInt32LE(3, 8); // MessageType = 3 (Authenticate)

  let offset = headerLength;

  // DomainNameFields (offset 28)
  const domainOffset = offset;
  domainBuf.copy(msg, offset);
  offset += domainBuf.length;

  // UserNameFields (offset 36)
  const userOffset = offset;
  userBuf.copy(msg, offset);
  offset += userBuf.length;

  // WorkstationFields (offset 44)
  const workstationOffset = offset;
  workstationBuf.copy(msg, offset);
  offset += workstationBuf.length;

  // LmChallengeResponseFields (offset 12)
  const lmOffset = offset;
  lmChallengeResponse.copy(msg, offset);
  offset += lmChallengeResponse.length;

  // NtChallengeResponseFields (offset 20)
  const ntOffset = offset;
  ntChallengeResponse.copy(msg, offset);
  offset += ntChallengeResponse.length;

  // EncryptedRandomSessionKeyFields (offset 52)
  const sessionKeyOffset = offset;

  writeSecurityBuffer(msg, 12, lmChallengeResponse.length, lmOffset);
  writeSecurityBuffer(msg, 20, ntChallengeResponse.length, ntOffset);
  writeSecurityBuffer(msg, 28, domainBuf.length, domainOffset);
  writeSecurityBuffer(msg, 36, userBuf.length, userOffset);
  writeSecurityBuffer(msg, 44, workstationBuf.length, workstationOffset);
  writeSecurityBuffer(msg, 52, encryptedSessionKeyBuf.length, sessionKeyOffset);
  msg.writeUInt32LE(negotiateFlags >>> 0, 60);

  return msg.toString("base64");
}
