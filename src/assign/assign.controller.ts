import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators.js';
import { Can } from '@nestjs/authorization';
import { AccessPolicy } from '../access/access.policy.js';
import type { AuthUser } from '../common/types.js';
import {
  AssignJob,
  CancelAssignment,
  LeaveInput,
  LeaveQuery,
  QueueQuery,
  ReelmakersQuery,
  type ReelmakersQueryInput,
  type QueueQueryInput,
  type AssignJobInput,
  type CancelAssignmentInput,
  type LeaveInputT,
  type LeaveQueryInput,
} from './assign.schemas.js';
import { AssignService } from './assign.service.js';

const uuid = () => new ParseUUIDPipe();

@Controller()
export class AssignController {
  constructor(private readonly assign: AssignService) {}

  @Get('assign/queue')
  @Can(AccessPolicy, 'assignWork')
  queue(@Query({ schema: QueueQuery }) q: QueueQueryInput) {
    return this.assign.queue(q);
  }

  @Get('jobs/:id/candidates')
  @Can(AccessPolicy, 'assignWork')
  candidates(@Param('id', uuid()) id: string) {
    return this.assign.candidates(id);
  }

  @Post('jobs/:id/assign')
  @Can(AccessPolicy, 'assignWork')
  assignJob(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid()) id: string,
    @Body({ schema: AssignJob }) body: AssignJobInput,
  ) {
    return this.assign.assign(user, id, body);
  }

  /** Removes one reelmaker from a job. The others stay booked, and the job's status follows the bookings that remain. */
  @Post('assignments/:id/cancel')
  @Can(AccessPolicy, 'assignWork')
  cancelAssignment(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid()) id: string,
    @Body({ schema: CancelAssignment }) body: CancelAssignmentInput,
  ) {
    return this.assign.cancelAssignment(user, id, body);
  }

  @Get('reelmakers')
  @Can(AccessPolicy, 'viewReelmakers')
  reelmakers(@Query({ schema: ReelmakersQuery }) q: ReelmakersQueryInput) {
    return this.assign.reelmakers(q);
  }

  @Get('leave')
  @Can(AccessPolicy, 'assignWork')
  leave(@Query({ schema: LeaveQuery }) q: LeaveQueryInput) {
    return this.assign.leave(q);
  }

  @Post('leave')
  @Can(AccessPolicy, 'assignWork')
  addLeave(
    @CurrentUser() user: AuthUser,
    @Body({ schema: LeaveInput }) body: LeaveInputT,
  ) {
    return this.assign.addLeave(user, body);
  }

  @Delete('leave/:id')
  @Can(AccessPolicy, 'assignWork')
  removeLeave(@Param('id', uuid()) id: string) {
    return this.assign.removeLeave(id);
  }
}
