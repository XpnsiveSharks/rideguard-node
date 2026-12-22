import { Body, Controller, Get, Patch, Req, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { AlertLocationService } from './alert-location.service';
import { UpdateAlertLocationDto } from './alert-location.dto';

@Controller('settings/alert-location')
export class AlertLocationController {
  constructor(private readonly alertLocationService: AlertLocationService) {}

  @Get()
  getConfiguration(@Req() req: Request) {
    return this.alertLocationService.getConfiguration(this.uid(req));
  }

  @Patch()
  updateConfiguration(@Req() req: Request, @Body() body: UpdateAlertLocationDto) {
    return this.alertLocationService.updateConfiguration(this.uid(req), body);
  }

  private uid(req: Request): string {
    if (!req.user?.uid) throw new UnauthorizedException('User is not authenticated');
    return req.user.uid;
  }
}
