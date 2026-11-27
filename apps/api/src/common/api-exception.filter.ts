import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import type { ApiErrorResponse } from '@twohearts/contracts';

type HttpResponse = {
  status: (statusCode: number) => HttpResponse;
  json: (body: ApiErrorResponse) => void;
};

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<HttpResponse>();
    const statusCode =
      exception instanceof HttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
    const message =
      exception instanceof HttpException
        ? this.readMessage(exception.getResponse())
        : 'An unexpected error occurred';

    response.status(statusCode).json({
      success: false,
      error: {
        code: statusCode >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_ERROR',
        message,
      },
    });
  }

  private readMessage(errorResponse: string | object): string {
    if (typeof errorResponse === 'string') {
      return errorResponse;
    }

    if ('message' in errorResponse) {
      if (typeof errorResponse.message === 'string') return errorResponse.message;
      if (
        Array.isArray(errorResponse.message) &&
        errorResponse.message.every((message): message is string => typeof message === 'string')
      ) {
        return errorResponse.message.join('; ');
      }
    }

    return 'The request could not be completed';
  }
}
