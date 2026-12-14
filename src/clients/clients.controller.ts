import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { AccessPolicy } from '../access/access.policy.js';
import { CurrentUser } from '../auth/decorators.js';
import type { AuthUser } from '../common/types.js';
import {
  CreateClient,
  ListClientsQuery,
  UpdateClient,
  type CreateClientInput,
  type ListClientsInput,
  type UpdateClientInput,
} from './clients.schemas.js';
import { ClientsService } from './clients.service.js';

@Controller()
export class ClientsController {
  constructor(private readonly clients: ClientsService) {}

  @Get('clients')
  @Can(AccessPolicy, 'viewClients')
  list(@Query({ schema: ListClientsQuery }) q: ListClientsInput) {
    return this.clients.list(q);
  }

  @Get('clients/:id')
  @Can(AccessPolicy, 'viewClients')
  get(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.clients.get(id);
  }

  @Post('clients')
  @Can(AccessPolicy, 'manageClients')
  create(
    @CurrentUser() user: AuthUser,
    @Body({ schema: CreateClient }) body: CreateClientInput,
  ) {
    return this.clients.create(user, body);
  }

  @Patch('clients/:id')
  @Can(AccessPolicy, 'manageClients')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body({ schema: UpdateClient }) body: UpdateClientInput,
  ) {
    return this.clients.update(user, id, body);
  }
}
