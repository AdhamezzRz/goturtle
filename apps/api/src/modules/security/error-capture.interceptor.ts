import { Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import type { Request } from 'express';
import { catchError, throwError, type Observable } from 'rxjs';
import { ErrorEventsService, isServerError } from './error-events.service';

/**
 * Global interceptor (APP_INTERCEPTOR): every exception a handler throws that
 * AllExceptionsFilter will answer with a 5xx is stored as an error event.
 * The exception is re-thrown untouched, so the response does not change.
 */
@Injectable()
export class ErrorCaptureInterceptor implements NestInterceptor {
  constructor(private readonly errors: ErrorEventsService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      catchError((err: unknown) => {
        if (ctx.getType() === 'http' && isServerError(err)) {
          const req = ctx.switchToHttp().getRequest<Request & { principal?: { kind: string; userId?: string; role?: string; brandId?: string | null } }>();
          const status = typeof (err as { getStatus?: () => number }).getStatus === 'function' ? (err as { getStatus: () => number }).getStatus() : (err as { status?: number }).status ?? 500;
          const who = req.principal;
          void this.errors.record({
            kind: 'HTTP',
            error: err,
            method: req.method,
            route: (req.baseUrl ?? '') + ((req.route as { path?: string } | undefined)?.path ?? ''),
            path: req.originalUrl,
            statusCode: typeof status === 'number' && status >= 500 ? status : 500,
            context: {
              handler: `${ctx.getClass().name}.${ctx.getHandler().name}`,
              actor: who ? { kind: who.kind, role: who.role ?? null, userId: who.userId ?? null, brandId: who.brandId ?? null } : null,
              params: req.params,
              query: req.query,
              bodyKeys: req.body && typeof req.body === 'object' ? Object.keys(req.body).slice(0, 30) : [],
            },
          });
        }
        return throwError(() => err);
      }),
    );
  }
}
