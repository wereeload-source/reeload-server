import { Module } from '@nestjs/common';
import { ReviewModule } from '../review/review.module.js';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsService } from './notifications.service.js';
import { RemindersService } from './reminders.service.js';

@Module({
  imports: [ReviewModule],
  controllers: [NotificationsController],
  providers: [NotificationsService, RemindersService],
})
export class NotificationsModule {}
