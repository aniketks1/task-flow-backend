import { FastifyInstance } from 'fastify';
import { AppError, FieldError } from '../shared/errors/app-error.js';
import { RateLimitError } from '../shared/errors/http-errors.js';
import { ApiErrorResponse } from '../shared/http/api-response.js';

interface FastifyValidationError extends Error {
  statusCode: 400;
  code: 'FST_ERR_VALIDATION';
  validation: Array<{
    instancePath: string;
    message?: string;
    params?: { missingProperty?: string };
  }>;
}

function isFastifyValidationError(error: unknown): error is FastifyValidationError {
  return (
    error instanceof Error &&
    'code' in error &&
    error.code === 'FST_ERR_VALIDATION' &&
    'validation' in error &&
    Array.isArray(error.validation)
  );
}

function isFastifyBadRequestError(error: unknown): error is Error & { statusCode: number; code: string } {
  return (
    error instanceof Error &&
    'statusCode' in error &&
    typeof error.statusCode === 'number' &&
    error.statusCode >= 400 &&
    error.statusCode < 500
  );
}

function toFieldErrors(error: FastifyValidationError): FieldError[] {
  return error.validation.map((item) => {
    const path = item.instancePath.replace(/^\//, '').replaceAll('/', '.');

    return {
      field: item.params?.missingProperty ?? (path || 'body'),
      message: item.message ?? 'Invalid value',
    };
  });
}

// GLOBAL ERROR HANDLER
export function registerErrorHandler(app: FastifyInstance) {
  // Not Found Error Handler
  app.setNotFoundHandler((request, reply) => {
    const path = request.originalUrl.split('?')[0];

    const body: ApiErrorResponse = {
      success: false,
      error: {
        code: 'NOT_FOUND',
        message: `Route not found: ${request.method} ${path}`,
      },
    };
    return reply.code(404).send(body);
  });

  // Common Error Handler
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      if (error.statusCode >= 500) {
        request.log.error(error);
      }

      if (error instanceof RateLimitError && error.retryAfterSeconds) {
        reply.header('retry-after', error.retryAfterSeconds);
      }

      const body: ApiErrorResponse = {
        success: false,
        error: {
          code: error.code,
          message: error.message,
        },
      };

      if (error.details) {
        body.error.details = error.details;
      }

      return reply.code(error.statusCode).send(body);
    }

    if (isFastifyValidationError(error)) {
      const body: ApiErrorResponse = {
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Validation Failed',
          details: toFieldErrors(error),
        },
      };
      return reply.code(422).send(body);
    }

    if (isFastifyBadRequestError(error)) {
      const statusCode = error.statusCode;
      const code = statusCode === 413 ? 'PAYLOAD_TOO_LARGE' : 'BAD_REQUEST';

      const body: ApiErrorResponse = {
        success: false,
        error: {
          code,
          message: error.message,
        },
      };
      return reply.code(statusCode).send(body);
    }

    request.log.error(error);

    const body: ApiErrorResponse = {
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message:
          app.config.NODE_ENV === 'production'
            ? 'Something went wrong'
            : error instanceof Error
              ? error.message
              : 'Something went wrong',
      },
    };
    return reply.code(500).send(body);
  });
}
