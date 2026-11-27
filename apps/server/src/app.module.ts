import { Module } from "@nestjs/common";
import { CryptoModule } from "./crypto/crypto.module";
import { DatabaseModule } from "./db/database.module";
import { SfccModule } from "./sfcc/sfcc.module";
import { HealthController } from "./health/health.controller";

@Module({
  imports: [CryptoModule, DatabaseModule, SfccModule],
  controllers: [HealthController],
})
export class AppModule {}
