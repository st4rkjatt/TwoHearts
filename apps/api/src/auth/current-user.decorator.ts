import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { Request } from 'express';

import { AuthenticatedRequestUser } from './auth.types';

export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthenticatedRequestUser => {
    const request = context
      .switchToHttp()
      .getRequest<Request & { user: AuthenticatedRequestUser }>();
    return request.user;
  },
);
