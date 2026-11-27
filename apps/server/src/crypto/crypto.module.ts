import { Global, Logger, Module } from "@nestjs/common";
import { resolveMasterKey } from "../config/master-key";

import { KEYRING } from "./tokens";
export { KEYRING };

@Global()
@Module({
  providers: [
    {
      provide: KEYRING,
      useFactory: () => {
        const log = new Logger("MasterKey");
        const { keyring, source, path } = resolveMasterKey();
        if (source === "generated") {
          log.warn(
            `Generated a new master key at ${path}. Back it up outside this server: ` +
              "without it, stored secrets cannot be recovered.",
          );
        } else {
          log.log(`Master key loaded from ${source}`);
        }
        return keyring;
      },
    },
  ],
  exports: [KEYRING],
})
export class CryptoModule {}
