import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { asc, eq } from "drizzle-orm";
import { DB } from "../db/tokens";
import type { Database, InstanceType } from "../db/types";
import { environments, secretBlobs } from "../db/schema";
import { KEYRING } from "../crypto/tokens";
import { decryptSecret, encryptSecret, type Keyring, type SecretBlob } from "../crypto/secrets";
import { AuditService } from "../audit/audit.service";
import { SfccClient, SfccError } from "../sfcc/client";

export interface EnvironmentInput {
  name: string;
  kind: InstanceType;
  host: string;
  clientId?: string | null;
  clientSecret?: string | null; // undefined/empty = keep the stored one
  apiVersion?: string;
}

/** Hostname only: no scheme, path, port or credentials, so the server can't be pointed at arbitrary URLs. */
export const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;
const aad = (envId: string) => `env:${envId}:client_secret`;

export type FetchLike = typeof fetch;

@Injectable()
export class EnvironmentsService {
  /** Overridable in tests. */
  fetchImpl?: FetchLike;

  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(KEYRING) private readonly keyring: Keyring,
    private readonly audit: AuditService,
  ) {}

  /** Never returns the secret, only whether one is stored. */
  async list() {
    const rows = await this.db.select().from(environments).orderBy(asc(environments.name));
    return rows.map(({ credentialsSecretId, ...r }) => ({ ...r, hasSecret: !!credentialsSecretId }));
  }

  private validate(input: EnvironmentInput) {
    const host = input.host.trim().toLowerCase();
    if (!HOST_RE.test(host)) throw new BadRequestException("Host must be a plain hostname, e.g. zzxx-001.dx.commercecloud.salesforce.com");
    if (input.apiVersion && !/^v\d{2}_\d{1,2}$/.test(input.apiVersion)) throw new BadRequestException("API version looks like v24_5");
    return host;
  }

  async create(actorId: string, input: EnvironmentInput) {
    const host = this.validate(input);
    return this.db.transaction(async (tx) => {
      const [env] = await tx.insert(environments).values({
        name: input.name, kind: input.kind, host, clientId: input.clientId || null,
        apiVersion: input.apiVersion || "v24_5",
        // Production is never written directly: replication from staging carries the values.
        writable: input.kind !== "production",
      }).returning();
      if (input.clientSecret) {
        const [blob] = await tx.insert(secretBlobs).values(encryptSecret(input.clientSecret, this.keyring, aad(env!.id))).returning();
        await tx.update(environments).set({ credentialsSecretId: blob!.id }).where(eq(environments.id, env!.id));
      }
      await this.audit.record({ actorId, action: "environment.created", target: env!.id, details: { name: input.name, kind: input.kind, host } }, tx as unknown as Database);
      return { id: env!.id };
    });
  }

  async update(actorId: string, id: string, input: EnvironmentInput) {
    const host = this.validate(input);
    const [cur] = await this.db.select().from(environments).where(eq(environments.id, id));
    if (!cur) throw new NotFoundException();
    await this.db.transaction(async (tx) => {
      let credentialsSecretId = cur.credentialsSecretId;
      if (input.clientSecret) {
        const [blob] = await tx.insert(secretBlobs).values(encryptSecret(input.clientSecret, this.keyring, aad(id))).returning();
        credentialsSecretId = blob!.id;
      }
      await tx.update(environments).set({
        name: input.name, kind: input.kind, host, clientId: input.clientId || null,
        apiVersion: input.apiVersion || cur.apiVersion, writable: input.kind !== "production",
        credentialsSecretId, lastTestAt: null, lastTestOk: null, lastTestMessage: null,
      }).where(eq(environments.id, id));
    });
    await this.audit.record({ actorId, action: "environment.updated", target: id, details: { name: input.name, kind: input.kind, host, secretChanged: !!input.clientSecret } });
  }

  async remove(actorId: string, id: string) {
    await this.db.delete(environments).where(eq(environments.id, id));
    await this.audit.record({ actorId, action: "environment.deleted", target: id });
  }

  /** Builds a client with the decrypted secret. Callers must not log or return it. */
  async clientFor(id: string): Promise<SfccClient> {
    const [env] = await this.db.select().from(environments).where(eq(environments.id, id));
    if (!env) throw new NotFoundException();
    if (!env.clientId || !env.credentialsSecretId) throw new BadRequestException("Client id and secret are required");
    const [blob] = await this.db.select().from(secretBlobs).where(eq(secretBlobs.id, env.credentialsSecretId));
    const clientSecret = decryptSecret(blob as SecretBlob, this.keyring, aad(id));
    return new SfccClient({ host: env.host, clientId: env.clientId, clientSecret, apiVersion: env.apiVersion, fetchImpl: this.fetchImpl });
  }

  async test(actorId: string, id: string) {
    let ok = false;
    let message: string;
    try {
      const client = await this.clientFor(id);
      const { sites } = await client.ping();
      ok = true;
      message = `Connected. ${sites} site(s) visible.`;
    } catch (e) {
      message = e instanceof SfccError
        ? (e.status === 401 || e.status === 400 ? "Authentication failed: check client id, secret and API client roles." :
           e.status === 403 ? "Authenticated, but OCAPI Data API access is not granted for this client." : e.message)
        : (e as Error).message === "fetch failed" ? "Could not reach the host: check the hostname and network access from this server." : (e as Error).message;
    }
    await this.db.update(environments).set({ lastTestAt: new Date(), lastTestOk: ok, lastTestMessage: message }).where(eq(environments.id, id));
    await this.audit.record({ actorId, action: "environment.tested", target: id, details: { ok } });
    return { ok, message };
  }
}
