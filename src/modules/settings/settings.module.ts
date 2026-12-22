import { Module } from '@nestjs/common';
import { SettingsController } from './settings.controller';
import { SettingsService } from './settings.service';
import { FirebaseModule } from '@/infra/firebase/firebase.module';
import { AlertLocationController } from './alert-location.controller';
import { AlertLocationService } from './alert-location.service';

@Module({
  imports: [FirebaseModule],
  controllers: [SettingsController, AlertLocationController],
  providers: [SettingsService, AlertLocationService],
  exports: [SettingsService, AlertLocationService],
})
export class SettingsModule {}
