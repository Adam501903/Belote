import { createHmac, timingSafeEqual } from 'node:crypto';
import { CanActivate, ExecutionContext, Injectable, OnModuleInit, UnauthorizedException } from '@nestjs/common';

@Injectable()
export class InternalAuthGuard implements CanActivate, OnModuleInit {
  onModuleInit(): void {
    if (process.env.NODE_ENV === 'production' && !process.env.INTERNAL_API_SECRET) {
      throw new Error('INTERNAL_API_SECRET is required in production');
    }
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{
      headers: Record<string, string | string[] | undefined>;
      body: unknown;
    }>();
    const secret = process.env.INTERNAL_API_SECRET;
    if (!secret) throw new UnauthorizedException('Internal authentication is not configured');
    const timestamp = request.headers['x-internal-timestamp'];
    const signature = request.headers['x-internal-signature'];
    if (typeof timestamp !== 'string' || typeof signature !== 'string' || !/^\d{13}$/.test(timestamp)) {
      throw new UnauthorizedException('Invalid internal signature');
    }
    if (Math.abs(Date.now() - Number(timestamp)) > 5 * 60 * 1000) {
      throw new UnauthorizedException('Expired internal signature');
    }
    const expected = createHmac('sha256', secret)
      .update(`${timestamp}.${JSON.stringify(request.body ?? {})}`)
      .digest('hex');
    const supplied = Buffer.from(signature, 'hex');
    const expectedBuffer = Buffer.from(expected, 'hex');
    if (supplied.length !== expectedBuffer.length || !timingSafeEqual(supplied, expectedBuffer)) {
      throw new UnauthorizedException('Invalid internal signature');
    }
    return true;
  }
}
