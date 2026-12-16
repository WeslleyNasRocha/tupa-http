import { describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { GlobalStorageRepository } from "../../src/core/storage";
import { createDefaultRequest, generateId } from "../../src/shared/models";

describe("GlobalStorageRepository atomic JSON persistence", () => {
  test("persists Collections, nested Folders, Requests, Environments, and History across reloads", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tupa-storage-test-"));
    try {
      const repo1 = new GlobalStorageRepository(tmpDir);
      await repo1.load();

      // Auto-seeded Global and Local environments
      expect(repo1.getGlobalEnvironment()?.kind).toBe("global");
      expect(repo1.getLocalEnvironment()?.kind).toBe("local");

      const col = await repo1.createCollection("Core API");
      const folder1 = await repo1.createFolder(col.id, "V1", null);
      const folder2 = await repo1.createFolder(col.id, "Users", folder1.id);
      const req = await repo1.createRequest(col.id, folder2.id, {
        name: "List Users",
        method: "GET",
        url: "/users",
      });

      const staging = await repo1.createEnvironment("Staging");
      await repo1.setActiveEnvironment(staging.id);

      // Add 15 history entries with maxEntries = 10 -> retains 10 most recent
      for (let i = 0; i < 15; i++) {
        await repo1.addHistoryEntry(
          {
            id: generateId(),
            executedAt: new Date(Date.now() + i * 1000).toISOString(),
            requestSnapshot: createDefaultRequest({ url: `http://localhost/req-${i}` }),
            status: 200,
          },
          10,
        );
      }

      // Fresh instance simulates VS Code reload
      const repo2 = new GlobalStorageRepository(tmpDir);
      await repo2.load();

      expect(repo2.getCollections().map((c) => c.name)).toEqual(["Core API"]);
      expect(repo2.getActiveEnvironmentId()).toBe(staging.id);

      const loadedReq = repo2.getRequest(req.id);
      expect(loadedReq?.name).toBe("List Users");

      const ancestry = repo2.getAncestryForRequest(loadedReq!);
      expect(ancestry.collection?.id).toBe(col.id);
      expect(ancestry.foldersOuterToInner.map((f) => f.name)).toEqual(["V1", "Users"]);

      expect(repo2.getHistory()).toHaveLength(10);
      expect(repo2.getHistory()[0]?.requestSnapshot.url).toBe("http://localhost/req-14");

      // Duplicate collection creates fresh IDs for folders and requests
      const dup = await repo2.duplicateCollection(col.id);
      expect(dup).not.toBeNull();
      expect(dup!.id).not.toBe(col.id);
      const dupReqs = repo2.getRequests(dup!.id);
      expect(dupReqs).toHaveLength(1);
      expect(dupReqs[0]!.id).not.toBe(req.id);

      // Reset sort order cleanly re-indexes
      await repo2.resetSortOrder();
      expect(repo2.getCollections().map((c) => c.sortOrder)).toEqual([10, 20]);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
