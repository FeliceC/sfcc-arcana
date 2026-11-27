import { Module } from "@nestjs/common";
import { SfccClient } from "./client";

export const SFCC_CLIENT = Symbol("SFCC_CLIENT");

/**
 * Temporary: one client from env vars. Step 2 moves credentials to the
 * encrypted `environments` table so each environment has its own client.
 */
@Module({
  providers: [
    {
      provide: SFCC_CLIENT,
      useFactory: () => {
        const { SFCC_HOST, SFCC_CLIENT_ID, SFCC_CLIENT_SECRET } = process.env;
        if (!SFCC_HOST || !SFCC_CLIENT_ID || !SFCC_CLIENT_SECRET) return null;
        return new SfccClient({
          host: SFCC_HOST,
          clientId: SFCC_CLIENT_ID,
          clientSecret: SFCC_CLIENT_SECRET,
          apiVersion: process.env.SFCC_OCAPI_VERSION ?? "v24_5",
        });
      },
    },
  ],
  exports: [SFCC_CLIENT],
})
export class SfccModule {}
