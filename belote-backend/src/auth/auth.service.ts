import { Injectable, OnModuleInit, UnauthorizedException } from '@nestjs/common';
import { applicationDefault, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

@Injectable()
export class AuthService implements OnModuleInit {
  private devAuthEnabled = false;

  onModuleInit(): void {
    const nodeEnv = process.env.NODE_ENV ?? 'development';
    this.devAuthEnabled = process.env.DEV_AUTH_ENABLED === 'true';
    if (this.devAuthEnabled && nodeEnv === 'production') {
      throw new Error('DEV_AUTH_ENABLED cannot be used in production');
    }
    if (nodeEnv === 'production' || !this.devAuthEnabled) {
      if (!process.env.FIREBASE_PROJECT_ID) throw new Error('FIREBASE_PROJECT_ID is required');
      if (!getApps().length) {
        initializeApp({
          credential: applicationDefault(),
          projectId: process.env.FIREBASE_PROJECT_ID,
        });
      }
    }
  }

  async verifyToken(token: string): Promise<string> {
    if (this.devAuthEnabled) {
      const match = /^dev:([A-Za-z0-9_-]{1,128})$/.exec(token);
      if (match) return match[1];
    }
    try {
      // The revocation check needs a service account; local development runs without one.
      const decoded = await getAuth().verifyIdToken(token, process.env.NODE_ENV === 'production');
      if (!decoded.uid) throw new UnauthorizedException('Invalid identity token');
      return decoded.uid;
    } catch {
      throw new UnauthorizedException('Invalid or expired identity token');
    }
  }
}
