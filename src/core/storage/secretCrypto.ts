import * as crypto from "node:crypto";
import type { Environment, EnvironmentVariable } from "../../shared/models";

export const ENCRYPTED_ENVELOPE_PREFIX = "enc:v1:" as const;
export const AES_KEY_LENGTH = 32;
export const AES_IV_LENGTH = 12;
export const AES_AUTH_TAG_LENGTH = 16;

const DEFAULT_SCRYPT_SALT = "tupa-http:secret-crypto:v1";
const SCRYPT_OPTIONS: crypto.ScryptOptions = {
  N: 16384,
  r: 8,
  p: 1,
};

const HEX_KEY_REGEX = /^[0-9a-fA-F]{64}$/;
const STRICT_BASE64_REGEX = /^[A-Za-z0-9+/]*={0,2}$/;

export type SecretKeyInput = Buffer | Uint8Array | string;

/**
 * Normalizes a 256-bit key provided as a 32-byte Buffer/Uint8Array,
 * a 64-character hex string, or a base64 string encoding 32 bytes.
 */
function normalizeKey(key: SecretKeyInput): Buffer {
  if (Buffer.isBuffer(key)) {
    if (key.length !== AES_KEY_LENGTH) {
      throw new Error(
        `Invalid AES-256 key length: expected ${AES_KEY_LENGTH} bytes, received ${key.length}.`,
      );
    }
    return key;
  }

  if (key instanceof Uint8Array) {
    if (key.byteLength !== AES_KEY_LENGTH) {
      throw new Error(
        `Invalid AES-256 key length: expected ${AES_KEY_LENGTH} bytes, received ${key.byteLength}.`,
      );
    }
    return Buffer.from(key.buffer, key.byteOffset, key.byteLength);
  }

  if (typeof key === "string") {
    const trimmed = key.trim();
    if (HEX_KEY_REGEX.test(trimmed)) {
      return Buffer.from(trimmed, "hex");
    }
    if (
      trimmed.length > 0 &&
      trimmed.length % 4 === 0 &&
      STRICT_BASE64_REGEX.test(trimmed)
    ) {
      const decoded = Buffer.from(trimmed, "base64");
      if (decoded.length === AES_KEY_LENGTH) {
        return decoded;
      }
    }
    throw new Error(
      `Invalid AES-256 key string: expected 64-char hex or base64 encoding of ${AES_KEY_LENGTH} bytes.`,
    );
  }

  throw new Error("Invalid AES-256 key type.");
}

/**
 * Generates a cryptographically random 256-bit master key encoded as base64
 * (suitable for VS Code SecretStorage or environment injection).
 */
export function generateMasterKey(): string {
  return crypto.randomBytes(AES_KEY_LENGTH).toString("base64");
}

/**
 * Deterministically derives a 256-bit AES key from a user passphrase using scryptSync.
 */
export function deriveKeyFromPassphrase(
  passphrase: string,
  salt: string | Buffer = DEFAULT_SCRYPT_SALT,
): Buffer {
  if (!passphrase || passphrase.length === 0) {
    throw new Error("Passphrase must not be empty.");
  }
  const saltBuf = Buffer.isBuffer(salt) ? salt : Buffer.from(salt, "utf8");
  if (saltBuf.length === 0) {
    throw new Error("Salt must not be empty.");
  }
  return crypto.scryptSync(passphrase, saltBuf, AES_KEY_LENGTH, SCRYPT_OPTIONS);
}

/**
 * Checks whether a string is a syntactically valid versioned encrypted envelope:
 * `enc:v1:<base64(iv|authTag|ciphertext)>`.
 */
export function isEncryptedEnvelope(value: string): boolean {
  if (typeof value !== "string" || !value.startsWith(ENCRYPTED_ENVELOPE_PREFIX)) {
    return false;
  }
  const encoded = value.slice(ENCRYPTED_ENVELOPE_PREFIX.length);
  if (
    encoded.length === 0 ||
    encoded.length % 4 !== 0 ||
    !STRICT_BASE64_REGEX.test(encoded)
  ) {
    return false;
  }
  const raw = Buffer.from(encoded, "base64");
  if (raw.toString("base64") !== encoded) {
    return false;
  }
  return raw.length >= AES_IV_LENGTH + AES_AUTH_TAG_LENGTH;
}

/**
 * Encrypts a UTF-8 plaintext secret using AES-256-GCM.
 * Output format: `enc:v1:<base64(12-byte iv | 16-byte authTag | ciphertext)>`.
 */
export function encryptSecretValue(
  plaintext: string,
  key: SecretKeyInput,
  aad?: string | Buffer,
): string {
  const keyBuf = normalizeKey(key);
  const iv = crypto.randomBytes(AES_IV_LENGTH);
  const cipher = crypto.createCipheriv("aes-256-gcm", keyBuf, iv, {
    authTagLength: AES_AUTH_TAG_LENGTH,
  });

  if (aad !== undefined) {
    cipher.setAAD(Buffer.isBuffer(aad) ? aad : Buffer.from(aad, "utf8"));
  }

  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  const payload = Buffer.concat([iv, authTag, ciphertext]);

  return `${ENCRYPTED_ENVELOPE_PREFIX}${payload.toString("base64")}`;
}

/**
 * Decrypts a versioned AES-256-GCM envelope produced by `encryptSecretValue`.
 * Throws if the envelope format is invalid, the key is wrong, or the payload was tampered with.
 */
export function decryptSecretValue(
  envelope: string,
  key: SecretKeyInput,
  aad?: string | Buffer,
): string {
  if (typeof envelope !== "string" || !envelope.startsWith(ENCRYPTED_ENVELOPE_PREFIX)) {
    throw new Error(
      `Invalid encrypted secret envelope: expected prefix "${ENCRYPTED_ENVELOPE_PREFIX}".`,
    );
  }

  const encoded = envelope.slice(ENCRYPTED_ENVELOPE_PREFIX.length);
  if (
    encoded.length === 0 ||
    encoded.length % 4 !== 0 ||
    !STRICT_BASE64_REGEX.test(encoded)
  ) {
    throw new Error("Invalid encrypted secret envelope: malformed base64 payload.");
  }

  const payload = Buffer.from(encoded, "base64");
  if (payload.toString("base64") !== encoded) {
    throw new Error("Invalid encrypted secret envelope: non-canonical base64 payload.");
  }

  const minLength = AES_IV_LENGTH + AES_AUTH_TAG_LENGTH;
  if (payload.length < minLength) {
    throw new Error(
      `Invalid encrypted secret envelope: payload too short (expected at least ${minLength} bytes).`,
    );
  }

  const keyBuf = normalizeKey(key);
  const iv = payload.subarray(0, AES_IV_LENGTH);
  const authTag = payload.subarray(AES_IV_LENGTH, AES_IV_LENGTH + AES_AUTH_TAG_LENGTH);
  const ciphertext = payload.subarray(AES_IV_LENGTH + AES_AUTH_TAG_LENGTH);

  const decipher = crypto.createDecipheriv("aes-256-gcm", keyBuf, iv, {
    authTagLength: AES_AUTH_TAG_LENGTH,
  });

  if (aad !== undefined) {
    decipher.setAAD(Buffer.isBuffer(aad) ? aad : Buffer.from(aad, "utf8"));
  }
  decipher.setAuthTag(authTag);

  try {
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return plaintext.toString("utf8");
  } catch {
    throw new Error(
      "Failed to decrypt secret value: invalid key or tampered ciphertext/tag.",
    );
  }
}

/**
 * Encrypts only variables with `secret === true && encrypted === true`.
 * Already-encrypted envelopes are left untouched (idempotent).
 */
export function encryptVariables(
  variables: readonly EnvironmentVariable[],
  key: SecretKeyInput,
): EnvironmentVariable[] {
  return variables.map((variable) => {
    if (!variable.secret || !variable.encrypted) {
      return { ...variable };
    }
    if (isEncryptedEnvelope(variable.value)) {
      return { ...variable };
    }
    return {
      ...variable,
      value: encryptSecretValue(variable.value, key),
    };
  });
}

/**
 * Decrypts only variables with `secret === true && encrypted === true` whose value
 * carries the `enc:v1:` envelope prefix. Plaintext values are returned unchanged.
 */
export function decryptVariables(
  variables: readonly EnvironmentVariable[],
  key: SecretKeyInput,
): EnvironmentVariable[] {
  return variables.map((variable) => {
    if (!variable.secret || !variable.encrypted) {
      return { ...variable };
    }
    if (!variable.value.startsWith(ENCRYPTED_ENVELOPE_PREFIX)) {
      return { ...variable };
    }
    return {
      ...variable,
      value: decryptSecretValue(variable.value, key),
    };
  });
}

/**
 * Returns a copy of `environment` with all `secret: true && encrypted: true` variables encrypted.
 */
export function encryptEnvironmentSecrets(
  environment: Environment,
  key: SecretKeyInput,
): Environment {
  return {
    ...environment,
    variables: encryptVariables(environment.variables, key),
  };
}

/**
 * Returns a copy of `environment` with all encrypted `secret: true && encrypted: true` variables decrypted.
 */
export function decryptEnvironmentSecrets(
  environment: Environment,
  key: SecretKeyInput,
): Environment {
  return {
    ...environment,
    variables: decryptVariables(environment.variables, key),
  };
}
