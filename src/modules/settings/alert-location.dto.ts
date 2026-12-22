import { Type } from 'class-transformer';
import { IsIn, IsInt, IsString, Matches, Max, MaxLength, Min } from 'class-validator';

export interface AlertLocationConfiguration {
  enabled: boolean;
  designatedInstallationId: string | null;
  version: number;
}

export class UpdateAlertLocationDto {
  @IsIn(['enable', 'disable', 'replace-phone'])
  action!: 'enable' | 'disable' | 'replace-phone';

  // Preserve JSON types despite the global pipe's implicit primitive conversion.
  @Type(() => Object)
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER - 1)
  expectedVersion!: number;

  // Required even for disable: identifies the caller installation, not its account.
  // It is deliberately independent of push registration and notification consent.
  @Type(() => Object)
  @IsString()
  @MaxLength(128)
  @Matches(/^[A-Za-z0-9_-]+$/)
  installationId!: string;
}
