import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { Prisma } from '@prisma/client';
import { AppError } from '../errors/AppError';
import { fail } from '../utils/apiResponse';
import { logWithReq } from '../lib/logger';
import { uniqueViolationTargets } from '../utils/prismaErrors';

// Converts a Zod error into structured validation details.
function zodDetails(error: ZodError) {
  return {
    issues: error.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
      code: issue.code,
    })),
    fieldErrors: error.flatten().fieldErrors,
    formErrors: error.flatten().formErrors,
  };
}

// Maps application and infrastructure errors into API responses.
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  if (res.headersSent) return;

  // 0) Request body errors from express.json() (body-parser). These are client
  //    errors and must not surface as 500s.
  const bodyError = err as { type?: string; status?: number; expose?: boolean };
  if (bodyError?.type === 'entity.parse.failed') {
    return fail(res, req, 400, 'BAD_REQUEST', 'Malformed JSON body');
  }
  if (bodyError?.type === 'entity.too.large') {
    return fail(res, req, 413, 'PAYLOAD_TOO_LARGE', 'Request body is too large');
  }
  if (
    typeof bodyError?.type === 'string' &&
    bodyError.expose === true &&
    typeof bodyError.status === 'number' &&
    bodyError.status >= 400 &&
    bodyError.status < 500
  ) {
    return fail(res, req, bodyError.status, 'BAD_REQUEST', 'Bad request');
  }

  // 0) Prisma initialization errors (connection/config issues)
  if (err instanceof Prisma.PrismaClientInitializationError) {
    logWithReq(req, 'error', 'prisma_init_error', {
      errorMessage: err.message,
    });

    return fail(
      res,
      req,
      500,
      'DB_NOT_READY',
      'Database is not ready. Apply migrations and seed data.'
    );
  }

  // 0) Prisma validation errors (bad inputs / bad selects)
  if (err instanceof Prisma.PrismaClientValidationError) {
    logWithReq(req, 'warn', 'prisma_validation_error', {
      errorMessage: err.message,
    });
    return fail(res, req, 400, 'BAD_REQUEST', 'Bad request');
  }

  // 1) Zod validation errors
  if (err instanceof ZodError) {
    return fail(res, req, 400, 'VALIDATION_ERROR', 'Validation failed', zodDetails(err));
  }

  // 2) Our explicit application errors
  if (err instanceof AppError) {
    if (err.status >= 500) {
      logWithReq(req, 'error', 'request_error', {
        code: err.code,
        errorMessage: err.message,
        details: err.details,
      });
    } else {
      logWithReq(req, 'warn', 'request_error', {
        code: err.code,
        errorMessage: err.message,
        details: err.details,
      });
    }

    return fail(res, req, err.status, err.code, err.message, err.details);
  }

  // 3) Prisma known errors
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    // Missing tables/columns are usually a sign migrations haven't been applied.
    if (err.code === 'P2021') {
      logWithReq(req, 'error', 'prisma_error', {
        code: err.code,
        meta: err.meta,
      });

      return fail(
        res,
        req,
        500,
        'DB_NOT_READY',
        'Database schema is not ready. Run migrations and seed.'
      );
    }

    if (err.code === 'P2002') {
      logWithReq(req, 'warn', 'prisma_error', {
        code: err.code,
        meta: err.meta,
      });
      return fail(res, req, 409, 'CONFLICT', 'Conflict', {
        target: uniqueViolationTargets(err),
      });
    }

    if (err.code === 'P2025') {
      logWithReq(req, 'warn', 'prisma_error', {
        code: err.code,
        meta: err.meta,
      });
      return fail(res, req, 404, 'NOT_FOUND', 'Not found');
    }

    if (err.code === 'P2003') {
      logWithReq(req, 'warn', 'prisma_error', {
        code: err.code,
        meta: err.meta,
      });
      return fail(res, req, 409, 'CONFLICT', 'Conflict', {
        fieldName: (err.meta as any)?.field_name,
      });
    }

    logWithReq(req, 'error', 'prisma_error', {
      code: err.code,
      meta: err.meta,
    });
    return fail(res, req, 500, 'INTERNAL', 'Internal server error');
  }

  // 4) Unknown/unexpected
  const unknownError = err as {
    message?: string;
    stack?: string;
    name?: string;
  };

  logWithReq(req, 'error', 'request_error', {
    errorName: unknownError?.name,
    errorMessage: unknownError?.message,
    stack: unknownError?.stack,
  });

  return fail(res, req, 500, 'INTERNAL', 'Internal server error');
}
