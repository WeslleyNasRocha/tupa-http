import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { SCHEMA_VERSION } from "../../src/shared/constants";
import {
  createEnvironmentVariable,
  type Environment,
  type HttpRequest,
} from "../../src/shared/models";
import { GlobalStorageRepository } from "../../src/core/storage/globalRepository";
import {
  AES_AUTH_TAG_LENGTH,
  AES_IV_LENGTH,
  ENCRYPTED_ENVELOPE_PREFIX,
  decryptEnvironmentSecrets,
  decryptSecretValue,
  deriveKeyFromPassphrase,
  encryptEnvironmentSecrets,
  encryptSecretValue,
  generateMasterKey,
  isEncryptedEnvelope,
} from "../../src/core/storage/secretCrypto";
import {
  WorkspaceStorageRepository,
  buildSlugIdFilename,
  expandHomePath,
  extractShortId,
  resolveWorkspaceStorageRoot,
  slugifyName,
} from "../../src/core/storage/workspaceRepository";

const tempDirs: string[] = [];

async function makeTempDir(prefix = "tupa-ws-test-"): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function listAllFilesRecursive(root: string): Promise<string[]> {
  const results: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else {
        results.push(full);
      }
    }
  };
  await walk(root);
  return results.sort();
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe("secretCrypto (AES-256-GCM at-rest secret encryption)", () => {
  test("generateMasterKey produces distinct 32-byte base64 keys", () => {
    const k1 = generateMasterKey();
    const k2 = generateMasterKey();
    expect(k1).not.toBe(k2);
    expect(Buffer.from(k1, "base64").length).toBe(32);
    expect(Buffer.from(k2, "base64").length).toBe(32);
  });

  test("deriveKeyFromPassphrase via scryptSync is deterministic and salt-sensitive", () => {
    const a1 = deriveKeyFromPassphrase("correct-horse-battery-staple");
    const a2 = deriveKeyFromPassphrase("correct-horse-battery-staple");
    const b = deriveKeyFromPassphrase("different-passphrase");
    const c = deriveKeyFromPassphrase("correct-horse-battery-staple", "custom-salt");

    expect(a1.length).toBe(32);
    expect(a1.equals(a2)).toBe(true);
    expect(a1.equals(b)).toBe(false);
    expect(a1.equals(c)).toBe(false);
    expect(() => deriveKeyFromPassphrase("")).toThrow();
  });

  test("encryptSecretValue / decryptSecretValue round-trip with versioned envelope", () => {
    const key = generateMasterKey();
    const samples = [
      "",
      "super-secret-api-token-12345",
      "Unicode secret: Tupã 🔐 Olá mundo!",
      "multiline\nsecret\nvalue\twith=special$chars&%",
    ];

    for (const plaintext of samples) {
      const env1 = encryptSecretValue(plaintext, key);
      const env2 = encryptSecretValue(plaintext, key);

      expect(env1.startsWith(ENCRYPTED_ENVELOPE_PREFIX)).toBe(true);
      expect(isEncryptedEnvelope(env1)).toBe(true);
      // Fresh random 12-byte IV guarantees semantic security (distinct envelopes)
      expect(env1).not.toBe(env2);

      const rawPayload = Buffer.from(
        env1.slice(ENCRYPTED_ENVELOPE_PREFIX.length),
        "base64",
      );
      expect(rawPayload.length).toBe(
        AES_IV_LENGTH + AES_AUTH_TAG_LENGTH + Buffer.byteLength(plaintext, "utf8"),
      );

      expect(decryptSecretValue(env1, key)).toBe(plaintext);
      expect(decryptSecretValue(env2, key)).toBe(plaintext);
    }

    // Also supports 64-char hex string keys and derived Buffer keys with AAD
    const derived = deriveKeyFromPassphrase("team-passphrase");
    const hexKey = derived.toString("hex");
    const withAad = encryptSecretValue("jwt-secret", hexKey, "prod-env");
    expect(decryptSecretValue(withAad, derived, "prod-env")).toBe("jwt-secret");
    expect(() => decryptSecretValue(withAad, derived, "wrong-aad")).toThrow();
  });

  test("rejects tampered ciphertext, authTag, IV, wrong key, and malformed envelopes", () => {
    const key1 = generateMasterKey();
    const key2 = generateMasterKey();
    const envelope = encryptSecretValue("sensitive-bearer-token", key1);

    // Wrong key
    expect(() => decryptSecretValue(envelope, key2)).toThrow(/decrypt/i);

    const payload = Buffer.from(
      envelope.slice(ENCRYPTED_ENVELOPE_PREFIX.length),
      "base64",
    );

    // Tamper IV byte (index 0)
    const tamperedIv = Buffer.from(payload);
    tamperedIv[0] = (tamperedIv[0] ?? 0) ^ 0xff;
    expect(() =>
      decryptSecretValue(
        `${ENCRYPTED_ENVELOPE_PREFIX}${tamperedIv.toString("base64")}`,
        key1,
      ),
    ).toThrow(/decrypt/i);

    // Tamper AuthTag byte (index 12)
    const tamperedTag = Buffer.from(payload);
    tamperedTag[AES_IV_LENGTH] = (tamperedTag[AES_IV_LENGTH] ?? 0) ^ 0x01;
    expect(() =>
      decryptSecretValue(
        `${ENCRYPTED_ENVELOPE_PREFIX}${tamperedTag.toString("base64")}`,
        key1,
      ),
    ).toThrow(/decrypt/i);

    // Tamper ciphertext byte (last byte)
    const tamperedCipher = Buffer.from(payload);
    const lastIdx = tamperedCipher.length - 1;
    tamperedCipher[lastIdx] = (tamperedCipher[lastIdx] ?? 0) ^ 0x80;
    expect(() =>
      decryptSecretValue(
        `${ENCRYPTED_ENVELOPE_PREFIX}${tamperedCipher.toString("base64")}`,
        key1,
      ),
    ).toThrow(/decrypt/i);

    // Truncated / malformed envelopes
    expect(isEncryptedEnvelope("plaintext")).toBe(false);
    expect(isEncryptedEnvelope("enc:v1:not-base64!!!")).toBe(false);
    expect(isEncryptedEnvelope(`enc:v1:${Buffer.alloc(10).toString("base64")}`)).toBe(
      false,
    );
    expect(() => decryptSecretValue("plaintext", key1)).toThrow();
    expect(() =>
      decryptSecretValue(`enc:v1:${Buffer.alloc(10).toString("base64")}`, key1),
    ).toThrow();
  });

  test("encryptEnvironmentSecrets / decryptEnvironmentSecrets only touch secret && encrypted vars", () => {
    const key = generateMasterKey();
    const now = "2026-01-01T00:00:00.000Z";
    const env: Environment = {
      schemaVersion: SCHEMA_VERSION,
      id: "env-prod-12345678",
      name: "Production",
      kind: "named",
      sortOrder: 10,
      variables: [
        { ...createEnvironmentVariable("BASE_URL", "https://api.example.com", true, false) },
        {
          ...createEnvironmentVariable("NON_SECRET_FLAGGED", "plain-val", true, false),
          encrypted: true,
        },
        {
          ...createEnvironmentVariable("SECRET_UNENCRYPTED", "mask-only", true, true),
          encrypted: false,
        },
        {
          ...createEnvironmentVariable("API_SECRET", "s3cr3t-value", true, true),
          encrypted: true,
        },
      ],
      createdAt: now,
      updatedAt: now,
    };

    const encryptedOnce = encryptEnvironmentSecrets(env, key);
    // Original object not mutated
    expect(env.variables[3]?.value).toBe("s3cr3t-value");

    expect(encryptedOnce.variables[0]?.value).toBe("https://api.example.com");
    expect(encryptedOnce.variables[1]?.value).toBe("plain-val");
    expect(encryptedOnce.variables[2]?.value).toBe("mask-only");
    expect(isEncryptedEnvelope(encryptedOnce.variables[3]?.value ?? "")).toBe(true);

    // Idempotent: second encryption pass preserves existing ciphertext
    const encryptedTwice = encryptEnvironmentSecrets(encryptedOnce, key);
    expect(encryptedTwice.variables[3]?.value).toBe(encryptedOnce.variables[3]?.value);

    // Round-trip decryption
    const decrypted = decryptEnvironmentSecrets(encryptedOnce, key);
    expect(decrypted.variables[0]?.value).toBe("https://api.example.com");
    expect(decrypted.variables[1]?.value).toBe("plain-val");
    expect(decrypted.variables[2]?.value).toBe("mask-only");
    expect(decrypted.variables[3]?.value).toBe("s3cr3t-value");
    expect(decrypted.variables[3]?.secret).toBe(true);
    expect(decrypted.variables[3]?.encrypted).toBe(true);
  });
});

describe("WorkspaceStorageRepository root resolution & naming", () => {
  test("expands $HOME, ${HOME}, and ~/ in customLocation", () => {
    const fakeHome = path.resolve("/tmp/tupa-fake-home");

    expect(expandHomePath("$HOME/shared-tupa", { homeDir: fakeHome })).toBe(
      `${fakeHome}/shared-tupa`,
    );
    expect(expandHomePath("${HOME}/.config/tupa", { homeDir: fakeHome })).toBe(
      `${fakeHome}/.config/tupa`,
    );
    expect(expandHomePath("~/my-requests", { homeDir: fakeHome })).toBe(
      `${fakeHome}/my-requests`,
    );

    const root1 = resolveWorkspaceStorageRoot({
      workspacePath: "/projects/app",
      customLocation: "$HOME/central-tupa-repo",
      homeDir: fakeHome,
    });
    expect(root1).toBe(path.resolve(fakeHome, "central-tupa-repo"));

    const root2 = resolveWorkspaceStorageRoot({
      workspacePath: "/projects/app",
      customLocation: "~/central-tupa-repo",
      homeDir: fakeHome,
    });
    expect(root2).toBe(path.resolve(fakeHome, "central-tupa-repo"));

    const root3 = resolveWorkspaceStorageRoot({
      workspacePath: "/projects/app",
      workspaceRelativePath: "api/.tupa-custom",
    });
    expect(root3).toBe(path.resolve("/projects/app", "api/.tupa-custom"));

    const rootDefault = resolveWorkspaceStorageRoot({
      workspacePath: "/projects/app",
    });
    expect(rootDefault).toBe(path.resolve("/projects/app", ".tupa-http"));
  });

  test("slugifyName, extractShortId, and buildSlugIdFilename are deterministic", () => {
    expect(slugifyName("Tupã Users & Auth API!")).toBe("tupa-users-auth-api");
    expect(slugifyName("   ***   ", "request")).toBe("request");
    expect(extractShortId("9F3A1C2B-1234-4567-89ab-cdef01234567")).toBe("9f3a1c2b");
    expect(
      buildSlugIdFilename("Create User", "9f3a1c2b-1234-4567-89ab-cdef01234567"),
    ).toBe("create-user_9f3a1c2b.json");
  });
});

describe("WorkspaceStorageRepository layout, .gitignore & diff isolation", () => {
  test("creates deterministic .tupa-http/ one-file-per-request layout and seeds .gitignore", async () => {
    const workspacePath = await makeTempDir();
    const repo = new WorkspaceStorageRepository({
      workspacePath,
      jsonFileIndentSize: 4,
    });

    await repo.loadAll();

    const col = await repo.createCollection("Tupã Orders API");
    const folder = await repo.createFolder(col.id, "Admin Endpoints");
    const req = await repo.createRequest(col.id, folder.id, {
      name: "Create Order",
      method: "POST",
      url: "https://api.example.com/orders",
    });
    const staging = await repo.createEnvironment("Staging EU");

    const expectedColDir = path.join(
      repo.storageRoot,
      "collections",
      `tupa-orders-api_${extractShortId(col.id)}`,
    );
    const expectedColFile = path.join(expectedColDir, "collection.json");
    const expectedFolderFile = path.join(
      expectedColDir,
      "folders",
      `admin-endpoints_${extractShortId(folder.id)}.json`,
    );
    const expectedReqFile = path.join(
      expectedColDir,
      "requests",
      `create-order_${extractShortId(req.id)}.json`,
    );
    const expectedGlobalEnv = path.join(
      repo.storageRoot,
      "environments",
      "global.env.json",
    );
    const expectedLocalEnv = path.join(
      repo.storageRoot,
      "environments",
      "local.env.json",
    );
    const expectedStagingEnv = path.join(
      repo.storageRoot,
      "environments",
      `staging-eu_${extractShortId(staging.id)}.env.json`,
    );

    expect(repo.getEntityFilePath("collection", col.id)).toBe(expectedColFile);
    expect(repo.getEntityFilePath("folder", folder.id)).toBe(expectedFolderFile);
    expect(repo.getEntityFilePath("request", req.id)).toBe(expectedReqFile);
    expect(repo.getEntityFilePath("environment", staging.id)).toBe(expectedStagingEnv);

    // Verify all files exist on disk
    for (const p of [
      expectedColFile,
      expectedFolderFile,
      expectedReqFile,
      expectedGlobalEnv,
      expectedLocalEnv,
      expectedStagingEnv,
      repo.gitignoreFilePath,
    ]) {
      const stat = await fs.stat(p);
      expect(stat.isFile()).toBe(true);
    }

    // Verify indent=4, trailing newline, and canonical key sorting
    const reqText = await fs.readFile(expectedReqFile, "utf8");
    expect(reqText.endsWith("\n")).toBe(true);
    expect(reqText).toContain('\n    "assertions": []');
    const parsedReq = JSON.parse(reqText) as Record<string, unknown>;
    const keys = Object.keys(parsedReq);
    expect(keys).toEqual([...keys].sort());

    // Verify .gitignore seeded with local.env.json and history.json
    const gitignore = await fs.readFile(repo.gitignoreFilePath, "utf8");
    expect(gitignore).toContain("local.env.json");
    expect(gitignore).toContain("history.json");
  });

  test("never overwrites user additions in .tupa-http/.gitignore", async () => {
    const workspacePath = await makeTempDir();
    const storageRoot = path.join(workspacePath, ".tupa-http");
    await fs.mkdir(storageRoot, { recursive: true });

    const gitignorePath = path.join(storageRoot, ".gitignore");
    const customContent = "# Team custom rules\nmy-personal.env.json\n*.bak\n";
    await fs.writeFile(gitignorePath, customContent, "utf8");

    const repo = new WorkspaceStorageRepository({ workspacePath });
    await repo.loadAll();

    const afterSeed = await fs.readFile(gitignorePath, "utf8");
    expect(afterSeed).toContain("# Team custom rules");
    expect(afterSeed).toContain("my-personal.env.json");
    expect(afterSeed).toContain("*.bak");
    expect(afterSeed).toContain("local.env.json");
    expect(afterSeed).toContain("history.json");

    // Second reload should not duplicate entries or touch the file
    const statBefore = await fs.stat(gitignorePath);
    await new Promise((r) => setTimeout(r, 20));
    await repo.loadAll();
    const statAfter = await fs.stat(gitignorePath);
    const afterSecondLoad = await fs.readFile(gitignorePath, "utf8");
    expect(afterSecondLoad).toBe(afterSeed);
    expect(statAfter.mtimeMs).toBe(statBefore.mtimeMs);
  });

  test("editing one request touches ONLY that request's single file and never local.env.json or config", async () => {
    const workspacePath = await makeTempDir();
    const repo = new WorkspaceStorageRepository({ workspacePath });
    await repo.loadAll();

    const col = await repo.createCollection("Payments");
    const reqA = await repo.createRequest(col.id, null, {
      name: "List Charges",
      method: "GET",
      url: "https://api.example.com/charges",
    });
    const reqB = await repo.createRequest(col.id, null, {
      name: "Refund Charge",
      method: "POST",
      url: "https://api.example.com/refunds",
    });
    const staging = await repo.createEnvironment("Staging");

    // Capture mtimes and contents of EVERY file in .tupa-http/
    const allFilesBefore = await listAllFilesRecursive(repo.storageRoot);
    const snapshotsBefore = new Map<string, { content: string; mtimeMs: number }>();
    for (const filePath of allFilesBefore) {
      const [content, stat] = await Promise.all([
        fs.readFile(filePath, "utf8"),
        fs.stat(filePath),
      ]);
      snapshotsBefore.set(filePath, { content, mtimeMs: stat.mtimeMs });
    }

    // Small pause so any filesystem write produces a distinct mtime
    await new Promise((r) => setTimeout(r, 25));

    // Edit ONLY reqA and switch active environment in default workspaceState mode
    await repo.saveRequest({
      ...reqA,
      url: "https://api.example.com/v2/charges",
    });
    await repo.setActiveEnvironment(staging.id);

    const reqAPath = repo.getEntityFilePath("request", reqA.id);
    expect(reqAPath).toBeDefined();

    const allFilesAfter = await listAllFilesRecursive(repo.storageRoot);
    expect(allFilesAfter).toEqual(allFilesBefore);

    const modifiedFiles: string[] = [];
    for (const filePath of allFilesAfter) {
      const [content, stat] = await Promise.all([
        fs.readFile(filePath, "utf8"),
        fs.stat(filePath),
      ]);
      const prev = snapshotsBefore.get(filePath);
      if (!prev || prev.content !== content || prev.mtimeMs !== stat.mtimeMs) {
        modifiedFiles.push(filePath);
      }
    }

    expect(modifiedFiles).toEqual([reqAPath!]);

    // Specifically verify reqB, local.env.json, and tupa.config.json are byte-for-byte unchanged
    const reqBPath = repo.getEntityFilePath("request", reqB.id)!;
    const localEnvPath = path.join(repo.storageRoot, "environments", "local.env.json");
    const reqBSnap = snapshotsBefore.get(reqBPath);
    const localEnvSnap = snapshotsBefore.get(localEnvPath);
    const configSnap = snapshotsBefore.get(repo.configFilePath);
    expect(reqBSnap).toBeDefined();
    expect(localEnvSnap).toBeDefined();
    expect(configSnap).toBeDefined();
    expect(await fs.readFile(reqBPath, "utf8")).toBe(reqBSnap!.content);
    expect(await fs.readFile(localEnvPath, "utf8")).toBe(localEnvSnap!.content);
    expect(await fs.readFile(repo.configFilePath, "utf8")).toBe(configSnap!.content);
  });

  test("freezeModifiedTimestamps preserves updatedAt across edits for clean Git diffs", async () => {
    const workspacePath = await makeTempDir();
    const frozenRepo = new WorkspaceStorageRepository({
      workspacePath,
      freezeModifiedTimestamps: true,
    });
    await frozenRepo.loadAll();

    const col = await frozenRepo.createCollection("Catalog");
    const req = await frozenRepo.createRequest(col.id, null, {
      name: "Get Item",
      url: "https://api.example.com/items/1",
    });
    const env = await frozenRepo.createEnvironment("Dev");

    const originalReqUpdatedAt = req.updatedAt;
    const originalEnvUpdatedAt = env.updatedAt;
    expect(originalReqUpdatedAt).toBeDefined();

    await new Promise((r) => setTimeout(r, 20));

    const savedReq = await frozenRepo.saveRequest({
      ...req,
      url: "https://api.example.com/items/2",
      updatedAt: "2099-12-31T23:59:59.000Z",
    });
    const savedEnv = await frozenRepo.saveEnvironment({
      ...env,
      variables: [createEnvironmentVariable("HOST", "localhost:3000")],
      updatedAt: "2099-12-31T23:59:59.000Z",
    });

    expect(savedReq.updatedAt).toBe(originalReqUpdatedAt);
    expect(savedEnv.updatedAt).toBe(originalEnvUpdatedAt);

    // Confirm on-disk JSON preserved the original updatedAt
    const diskReq = JSON.parse(
      await fs.readFile(frozenRepo.getEntityFilePath("request", req.id)!, "utf8"),
    ) as HttpRequest;
    expect(diskReq.updatedAt).toBe(originalReqUpdatedAt);
    expect(diskReq.url).toBe("https://api.example.com/items/2");

    // Non-frozen repo updates updatedAt normally
    const mutableRepo = new WorkspaceStorageRepository({
      workspacePath,
      freezeModifiedTimestamps: false,
    });
    await mutableRepo.loadAll();
    await new Promise((r) => setTimeout(r, 15));
    const updatedMutable = await mutableRepo.saveRequest({
      ...savedReq,
      url: "https://api.example.com/items/3",
    });
    expect(updatedMutable.updatedAt).not.toBe(originalReqUpdatedAt);
  });
});

describe("WorkspaceStorageRepository self-write suppression & external git pull reload", () => {
  test("suppresses recent self-writes and reloads external file modifications cleanly", async () => {
    const workspacePath = await makeTempDir();
    const repo = new WorkspaceStorageRepository({
      workspacePath,
      selfWriteWindowMs: 500,
    });
    await repo.loadAll();

    const col = await repo.createCollection("Users");
    const req = await repo.createRequest(col.id, null, {
      name: "Get Profile",
      method: "GET",
      url: "https://api.example.com/me",
    });
    const reqPath = repo.getEntityFilePath("request", req.id)!;

    // Immediately after our own write, isSelfWrite is true and reloadIfExternal suppresses reload
    const now = Date.now();
    expect(repo.isSelfWrite(reqPath, now)).toBe(true);
    expect(await repo.reloadIfExternal(reqPath, now)).toBe(false);

    // After the self-write window elapses, isSelfWrite returns false
    const afterWindow = now + 600;
    expect(repo.isSelfWrite(reqPath, afterWindow)).toBe(false);

    // Simulate an external `git pull` editing reqPath AND adding a new request file
    const pulledReq: HttpRequest = {
      ...req,
      url: "https://api.example.com/v2/me",
      method: "POST",
    };
    await fs.writeFile(reqPath, `${JSON.stringify(pulledReq, null, 2)}\n`, "utf8");

    const externalReqPath = path.join(
      path.dirname(reqPath),
      "delete-account_deadbeef.json",
    );
    const externalReq: HttpRequest = {
      ...req,
      id: "deadbeef-0000-4000-8000-000000000001",
      name: "Delete Account",
      method: "DELETE",
      url: "https://api.example.com/v2/me",
      sortOrder: 20,
    };
    await fs.writeFile(
      externalReqPath,
      `${JSON.stringify(externalReq, null, 2)}\n`,
      "utf8",
    );

    // External new file is never marked as a self-write
    expect(repo.isSelfWrite(externalReqPath, now)).toBe(false);

    // Trigger watcher reload
    const reloaded = await repo.reloadIfExternal(externalReqPath, now);
    expect(reloaded).toBe(true);

    expect(repo.getRequest(req.id)?.url).toBe("https://api.example.com/v2/me");
    expect(repo.getRequest(req.id)?.method).toBe("POST");
    expect(repo.getRequest(externalReq.id)?.name).toBe("Delete Account");
    expect(repo.getRequests(col.id).length).toBe(2);
  });
});

describe("WorkspaceStorageRepository CRUD, migration, snapshot & encrypted secrets", () => {
  test("migrates from GlobalStorageRepository snapshot and supports exportSnapshot & full CRUD", async () => {
    const globalRoot = await makeTempDir("tupa-global-");
    const workspacePath = await makeTempDir("tupa-ws-");

    // Populate a GlobalStorageRepository first
    const globalRepo = new GlobalStorageRepository(globalRoot);
    await globalRepo.load();
    const gCol = await globalRepo.createCollection("Core API");
    const gFolder = await globalRepo.createFolder(gCol.id, "Auth");
    const gReq = await globalRepo.createRequest(gCol.id, gFolder.id, {
      name: "Login",
      method: "POST",
      url: "{{baseUrl}}/login",
    });
    const gEnv = await globalRepo.createEnvironment("Production");
    await globalRepo.saveEnvironment({
      ...gEnv,
      variables: [createEnvironmentVariable("baseUrl", "https://prod.example.com")],
    });
    await globalRepo.setActiveEnvironment(gEnv.id);

    const workspaceRepo = new WorkspaceStorageRepository({
      workspacePath,
      activeEnvironmentPersistence: "file",
    });

    const migrated = await workspaceRepo.migrateFromGlobalSnapshot({
      collections: globalRepo.getCollections(),
      folders: globalRepo.getFolders(),
      requests: globalRepo.getRequests(),
      environments: globalRepo.getEnvironments(),
      activeEnvironmentId: globalRepo.getActiveEnvironmentId(),
    });

    expect(migrated.collections.map((c) => c.id)).toEqual([gCol.id]);
    expect(migrated.folders.map((f) => f.id)).toEqual([gFolder.id]);
    expect(migrated.requests.map((r) => r.id)).toEqual([gReq.id]);
    expect(migrated.activeEnvironmentId).toBe(gEnv.id);

    // Reload from fresh instance to verify on-disk persistence
    const reloadedRepo = new WorkspaceStorageRepository({
      workspacePath,
      activeEnvironmentPersistence: "file",
    });
    const reloaded = await reloadedRepo.loadAll();
    expect(reloaded.collections.length).toBe(1);
    expect(reloaded.folders.length).toBe(1);
    expect(reloaded.requests.length).toBe(1);
    expect(reloaded.activeEnvironmentId).toBe(gEnv.id);

    // Verify rename cleans up old file path
    const oldReqPath = reloadedRepo.getEntityFilePath("request", gReq.id)!;
    await reloadedRepo.saveRequest({
      ...reloadedRepo.getRequest(gReq.id)!,
      name: "Sign In",
    });
    const newReqPath = reloadedRepo.getEntityFilePath("request", gReq.id)!;
    expect(newReqPath).not.toBe(oldReqPath);
    expect(newReqPath).toContain(`sign-in_${extractShortId(gReq.id)}.json`);
    await expect(fs.stat(oldReqPath)).rejects.toThrow();
    expect((await fs.stat(newReqPath)).isFile()).toBe(true);

    // Duplicate & delete CRUD
    const dupCol = await reloadedRepo.duplicateCollection(gCol.id);
    expect(dupCol).not.toBeNull();
    expect(reloadedRepo.getCollections().length).toBe(2);
    expect(reloadedRepo.getRequests(dupCol!.id).length).toBe(1);

    await reloadedRepo.deleteCollection(dupCol!.id);
    expect(reloadedRepo.getCollections().length).toBe(1);
    expect(reloadedRepo.exportSnapshot().requests.length).toBe(1);

    // Rename collection relocates directory cleanly while preserving child files
    const oldColFile = reloadedRepo.getEntityFilePath("collection", gCol.id)!;
    const oldColDir = path.dirname(oldColFile);
    await reloadedRepo.saveCollection({
      ...reloadedRepo.getCollection(gCol.id)!,
      name: "Platform API",
    });
    const newColFile = reloadedRepo.getEntityFilePath("collection", gCol.id)!;
    const newColDir = path.dirname(newColFile);
    expect(newColDir).not.toBe(oldColDir);
    expect(newColDir).toContain(`platform-api_${extractShortId(gCol.id)}`);
    await expect(fs.stat(oldColDir)).rejects.toThrow();
    expect((await fs.stat(reloadedRepo.getEntityFilePath("request", gReq.id)!)).isFile()).toBe(
      true,
    );

    // Folder/request/environment duplicate, move, ancestry, ordered traversal, and delete
    const subFolder = await reloadedRepo.createFolder(gCol.id, "OAuth", gFolder.id);
    const movedReq = await reloadedRepo.moveRequest(gReq.id, gCol.id, subFolder.id, 1);
    expect(movedReq?.folderId).toBe(subFolder.id);
    const ancestry = reloadedRepo.getAncestryForRequest(movedReq!);
    expect(ancestry.collection?.id).toBe(gCol.id);
    expect(ancestry.foldersOuterToInner.map((f) => f.id)).toEqual([gFolder.id, subFolder.id]);
    const ordered = reloadedRepo.getOrderedRequestsForCollection(gCol.id);
    expect(ordered.length).toBe(1);
    expect(ordered[0]?.folderPath).toEqual(["Auth", "OAuth"]);

    const dupEnv = await reloadedRepo.duplicateEnvironment(gEnv.id);
    expect(dupEnv).not.toBeNull();
    await reloadedRepo.deleteEnvironment(dupEnv!.id);
    expect(reloadedRepo.getEnvironment(dupEnv!.id)).toBeUndefined();

    const deletedReqIds = await reloadedRepo.deleteFolder(gFolder.id);
    expect(deletedReqIds).toEqual([gReq.id]);
    expect(reloadedRepo.getRequests(gCol.id).length).toBe(0);
  });

  test("encrypts secret+encrypted environment variables at rest in .tupa-http/ and decrypts on load", async () => {
    const workspacePath = await makeTempDir();
    const secretKey = deriveKeyFromPassphrase("workspace-team-secret");

    const writerRepo = new WorkspaceStorageRepository({
      workspacePath,
      secretKey,
    });
    await writerRepo.loadAll();

    const prod = await writerRepo.createEnvironment("Prod");
    const saved = await writerRepo.saveEnvironment({
      ...prod,
      variables: [
        { ...createEnvironmentVariable("API_URL", "https://api.tupa.dev", true, false) },
        {
          ...createEnvironmentVariable("API_KEY", "tupa_live_987654321", true, true),
          encrypted: true,
        },
        {
          ...createEnvironmentVariable("DEBUG_TOKEN", "plain-masked-token", true, true),
          encrypted: false,
        },
      ],
    });

    // In-memory state remains usable plaintext
    expect(saved.variables[1]?.value).toBe("tupa_live_987654321");

    // On-disk JSON MUST NOT contain the plaintext secret
    const envPath = writerRepo.getEntityFilePath("environment", prod.id)!;
    const rawDiskText = await fs.readFile(envPath, "utf8");
    expect(rawDiskText).not.toContain("tupa_live_987654321");
    expect(rawDiskText).toContain("https://api.tupa.dev");
    expect(rawDiskText).toContain("plain-masked-token");

    const diskEnv = JSON.parse(rawDiskText) as Environment;
    expect(isEncryptedEnvelope(diskEnv.variables[1]?.value ?? "")).toBe(true);

    // Fresh repository with correct key decrypts cleanly
    const readerRepo = new WorkspaceStorageRepository({
      workspacePath,
      secretKey,
    });
    await readerRepo.loadAll();
    const loadedProd = readerRepo.getEnvironment(prod.id);
    expect(loadedProd?.variables[1]?.value).toBe("tupa_live_987654321");
    expect(loadedProd?.variables[1]?.secret).toBe(true);
    expect(loadedProd?.variables[1]?.encrypted).toBe(true);

    // Fresh repository with wrong key rejects tampered/wrong-key decryption
    const wrongKeyRepo = new WorkspaceStorageRepository({
      workspacePath,
      secretKey: deriveKeyFromPassphrase("wrong-passphrase"),
    });
    await expect(wrongKeyRepo.loadAll()).rejects.toThrow(/decrypt/i);
  });
});
